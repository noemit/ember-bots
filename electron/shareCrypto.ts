/**
 * End-to-end encryption (AES-256-GCM + HKDF-SHA-256) and chunked relay wire framing
 * for Ember Remote Session Sharing (`ember-share-v1`).
 *
 * Uses only WebCrypto (`globalThis.crypto`) and standard typed arrays so the exact same
 * module runs in Electron main (Node 22+), Bun tests, and the Guest browser UI on HTTPS.
 */

export const SHARE_PROTOCOL_VERSION = 1 as const;
/** Cloudflare Durable Objects enforce a 1 MiB WebSocket message limit; keep chunks safely under half. */
export const MAX_WS_CHUNK_BYTES = 512 * 1024;
/** Maximum reassembled E2EE payload for a single guest response (transcripts + inline screenshots). */
export const MAX_E2EE_RESPONSE_BYTES = 16 * 1024 * 1024;
/** Maximum reassembled E2EE payload for a single guest request (prompt + metadata). */
export const MAX_E2EE_REQUEST_BYTES = 128 * 1024;

export type ShareDirection = 'join-req' | 'join-res' | 'c2h' | 'h2c' | 'sse';

export type EncryptedEnvelope = {
  v: typeof SHARE_PROTOCOL_VERSION;
  /** Direction tag, authenticated in AAD. */
  dir: ShareDirection;
  /** Strictly monotonic sequence number per (guestId, direction); 0 for random-IV join frames. */
  seq: number;
  /** Base64url-encoded 96-bit (12-byte) AES-GCM IV. */
  iv: string;
  /** Base64url-encoded AES-256-GCM ciphertext + 128-bit auth tag. */
  ct: string;
};

const DIRECTION_PREFIX: Record<ShareDirection, Uint8Array> = {
  'join-req': new Uint8Array([0x4a, 0x52, 0x51, 0x31]), // JRQ1
  'join-res': new Uint8Array([0x4a, 0x52, 0x53, 0x31]), // JRS1
  c2h: new Uint8Array([0x43, 0x32, 0x48, 0x31]),        // C2H1
  h2c: new Uint8Array([0x48, 0x32, 0x43, 0x31]),        // H2C1
  sse: new Uint8Array([0x53, 0x53, 0x45, 0x31]),        // SSE1
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export type ShareCryptoKey = Awaited<ReturnType<typeof globalThis.crypto.subtle.importKey>>;

const getCrypto = (): typeof globalThis.crypto => {
  const c = globalThis.crypto;
  if (!c || !c.subtle) {
    throw new Error('WebCrypto is unavailable in this runtime. Use HTTPS for shared Ember sessions.');
  }
  return c;
};

export const toBase64Url = (bytes: Uint8Array): string => {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64url');
  }
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

export const fromBase64Url = (raw: string): Uint8Array => {
  if (typeof raw !== 'string' || !/^[A-Za-z0-9_-]*$/.test(raw)) {
    throw new Error('Invalid base64url encoding');
  }
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(raw, 'base64url');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const padded = raw.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (raw.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
};

export const randomBytesUrl = (byteLength: number): string => {
  const bytes = new Uint8Array(byteLength);
  getCrypto().getRandomValues(bytes);
  return toBase64Url(bytes);
};

export const generateShareId = (): string => randomBytesUrl(16);
export const generateRoomKey = (): string => randomBytesUrl(32);
export const generateHostSecret = (): string => randomBytesUrl(32);
export const generateNonce = (): string => randomBytesUrl(32);

export const isValidShareId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(value);

export const isValidRoomKey = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{40,64}$/.test(value)) return false;
  try {
    return fromBase64Url(value).byteLength === 32;
  } catch {
    return false;
  }
};

const concatBytes = (...arrays: Uint8Array[]): Uint8Array => {
  const total = arrays.reduce((sum, item) => sum + item.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const item of arrays) {
    out.set(item, offset);
    offset += item.byteLength;
  }
  return out;
};

/** Copy into a fresh ArrayBuffer-backed Uint8Array so strict TS BufferSource checks pass cleanly. */
const toBufferSource = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy;
};

const importHkdfKey = (ikm: Uint8Array): Promise<ShareCryptoKey> =>
  getCrypto().subtle.importKey('raw', toBufferSource(ikm), 'HKDF', false, ['deriveKey']);

/** Derive the AES-256-GCM key used solely for the encrypted join handshake under `roomKey`. */
export const deriveJoinKey = async (roomKeyB64: string, shareId: string): Promise<ShareCryptoKey> => {
  const raw = fromBase64Url(roomKeyB64);
  if (raw.byteLength !== 32) throw new Error('Invalid room key length');
  const baseKey = await importHkdfKey(raw);
  return getCrypto().subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: toBufferSource(encoder.encode(`ember-share-v1-join-salt:${shareId}`)),
      info: toBufferSource(encoder.encode(`ember-share-v1-join:${shareId}`)),
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
};

/** Stretch an optional human join code with PBKDF2-SHA-256 before mixing it into the session key. */
export const deriveJoinCodeMaterial = async (joinCode: string, shareId: string): Promise<Uint8Array> => {
  const normalized = joinCode.trim().toUpperCase();
  const baseKey = await getCrypto().subtle.importKey(
    'raw',
    toBufferSource(encoder.encode(normalized)),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await getCrypto().subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: toBufferSource(encoder.encode(`ember-share-v1-code:${shareId}`)),
      iterations: 100_000,
    },
    baseKey,
    256
  );
  return new Uint8Array(bits);
};

/** Derive a unique per-guest AES-256-GCM session key bound to roomKey, nonces, guestId, and optional joinCode. */
export const deriveGuestSessionKey = async (params: {
  roomKey: string;
  shareId: string;
  guestId: string;
  guestNonce: string;
  hostNonce: string;
  joinCodeMaterial?: Uint8Array;
}): Promise<ShareCryptoKey> => {
  const rawRoom = fromBase64Url(params.roomKey);
  const rawGuestNonce = fromBase64Url(params.guestNonce);
  const rawHostNonce = fromBase64Url(params.hostNonce);
  if (rawRoom.byteLength !== 32 || rawGuestNonce.byteLength !== 32 || rawHostNonce.byteLength !== 32) {
    throw new Error('Invalid key derivation material');
  }
  const ikm = params.joinCodeMaterial ? concatBytes(rawRoom, params.joinCodeMaterial) : rawRoom;
  const baseKey = await importHkdfKey(ikm);
  return getCrypto().subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: toBufferSource(concatBytes(rawGuestNonce, rawHostNonce)),
      info: toBufferSource(encoder.encode(`ember-share-v1-session:${params.shareId}:${params.guestId}`)),
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
};

const buildDeterministicIv = (dir: ShareDirection, seq: number): Uint8Array => {
  if (!Number.isSafeInteger(seq) || seq < 0) throw new Error('Invalid sequence number');
  const iv = new Uint8Array(12);
  iv.set(DIRECTION_PREFIX[dir], 0);
  const view = new DataView(iv.buffer);
  const hi = Math.floor(seq / 0x100000000);
  const lo = seq >>> 0;
  view.setUint32(4, hi, false);
  view.setUint32(8, lo, false);
  return iv;
};

const buildAad = (
  shareId: string,
  guestId: string,
  dir: ShareDirection,
  seq: number,
  route: string
): Uint8Array<ArrayBuffer> =>
  toBufferSource(encoder.encode(`ember-share-v1|${shareId}|${guestId}|${dir}|${seq}|${route}`));

/** Encrypt raw bytes into an authenticated AES-256-GCM envelope. */
export const encryptBytes = async (params: {
  key: ShareCryptoKey;
  shareId: string;
  guestId: string;
  dir: ShareDirection;
  seq: number;
  route: string;
  plaintext: Uint8Array;
}): Promise<EncryptedEnvelope> => {
  const useRandomIv = params.dir === 'join-req' || params.dir === 'join-res';
  const iv = useRandomIv ? new Uint8Array(12) : buildDeterministicIv(params.dir, params.seq);
  if (useRandomIv) getCrypto().getRandomValues(iv);
  const aad = buildAad(params.shareId, params.guestId, params.dir, params.seq, params.route);
  const ciphertext = await getCrypto().subtle.encrypt(
    { name: 'AES-GCM', iv: toBufferSource(iv), additionalData: aad, tagLength: 128 },
    params.key,
    toBufferSource(params.plaintext)
  );
  return {
    v: SHARE_PROTOCOL_VERSION,
    dir: params.dir,
    seq: params.seq,
    iv: toBase64Url(iv),
    ct: toBase64Url(new Uint8Array(ciphertext)),
  };
};

/** Decrypt and verify an authenticated AES-256-GCM envelope. */
export const decryptBytes = async (params: {
  key: ShareCryptoKey;
  shareId: string;
  guestId: string;
  expectedDir: ShareDirection;
  route: string;
  envelope: EncryptedEnvelope;
  /** Optional minimum strictly-increasing seq check (for c2h/h2c/sse). */
  minSeq?: number;
}): Promise<{ seq: number; plaintext: Uint8Array }> => {
  const { envelope } = params;
  if (!envelope || typeof envelope !== 'object') throw new Error('Invalid encrypted envelope');
  if (envelope.v !== SHARE_PROTOCOL_VERSION) throw new Error('Unsupported share protocol version');
  if (envelope.dir !== params.expectedDir) throw new Error('Encrypted direction mismatch');
  if (!Number.isSafeInteger(envelope.seq) || envelope.seq < 0) throw new Error('Invalid envelope sequence');
  if (params.minSeq !== undefined && envelope.seq < params.minSeq) {
    throw new Error('Replayed or out-of-order encrypted message');
  }
  const iv = fromBase64Url(envelope.iv);
  if (iv.byteLength !== 12) throw new Error('Invalid AES-GCM IV length');
  const deterministic = params.expectedDir !== 'join-req' && params.expectedDir !== 'join-res';
  if (deterministic) {
    const expectedIv = buildDeterministicIv(params.expectedDir, envelope.seq);
    for (let i = 0; i < 12; i += 1) {
      if (iv[i] !== expectedIv[i]) throw new Error('IV does not match sequence');
    }
  }
  const ct = fromBase64Url(envelope.ct);
  if (ct.byteLength < 16) throw new Error('Truncated ciphertext');
  const aad = buildAad(params.shareId, params.guestId, envelope.dir, envelope.seq, params.route);
  const plain = await getCrypto().subtle.decrypt(
    { name: 'AES-GCM', iv: toBufferSource(iv), additionalData: aad, tagLength: 128 },
    params.key,
    toBufferSource(ct)
  );
  return { seq: envelope.seq, plaintext: new Uint8Array(plain) };
};

export const encryptJson = async (params: {
  key: ShareCryptoKey;
  shareId: string;
  guestId: string;
  dir: ShareDirection;
  seq: number;
  route: string;
  value: unknown;
}): Promise<EncryptedEnvelope> =>
  encryptBytes({
    key: params.key,
    shareId: params.shareId,
    guestId: params.guestId,
    dir: params.dir,
    seq: params.seq,
    route: params.route,
    plaintext: encoder.encode(JSON.stringify(params.value)),
  });

export const decryptJson = async <T = unknown>(params: {
  key: ShareCryptoKey;
  shareId: string;
  guestId: string;
  expectedDir: ShareDirection;
  route: string;
  envelope: EncryptedEnvelope;
  minSeq?: number;
}): Promise<{ seq: number; value: T }> => {
  const { seq, plaintext } = await decryptBytes(params);
  return { seq, value: JSON.parse(decoder.decode(plaintext)) as T };
};

export const isEncryptedEnvelope = (value: unknown): value is EncryptedEnvelope => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  return (
    rec.v === SHARE_PROTOCOL_VERSION &&
    typeof rec.dir === 'string' &&
    rec.dir in DIRECTION_PREFIX &&
    typeof rec.seq === 'number' &&
    Number.isSafeInteger(rec.seq) &&
    rec.seq >= 0 &&
    typeof rec.iv === 'string' &&
    typeof rec.ct === 'string'
  );
};

/** Split a byte payload into base64url chunks that stay safely below Cloudflare's 1 MiB WS frame limit. */
export const splitIntoRelayChunks = (
  bytes: Uint8Array,
  maxChunkBytes = MAX_WS_CHUNK_BYTES
): string[] => {
  if (bytes.byteLength === 0) return [];
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.byteLength; offset += maxChunkBytes) {
    chunks.push(toBase64Url(bytes.subarray(offset, Math.min(bytes.byteLength, offset + maxChunkBytes))));
  }
  return chunks;
};

/** Reassemble base64url chunks with a hard total-byte cap. */
export const joinRelayChunks = (chunks: readonly string[], maxTotalBytes: number): Uint8Array => {
  const decoded: Uint8Array[] = [];
  let total = 0;
  for (const chunk of chunks) {
    const bytes = fromBase64Url(chunk);
    total += bytes.byteLength;
    if (total > maxTotalBytes) {
      throw new Error(`Payload exceeds maximum allowed size of ${maxTotalBytes} bytes`);
    }
    decoded.push(bytes);
  }
  return concatBytes(...decoded);
};

// ---- Relay <-> Host WebSocket Multiplexing Protocol ---------------------------------

export type RelayToHostFrame =
  | { type: 'ping'; at: number }
  | {
      type: 'req';
      reqId: string;
      method: string;
      /** Subpath under `/s/<shareId>` (e.g. `/join`, `/api/session`, `/api/messages`). */
      subpath: string;
      /** Optional opaque guest cookie value forwarded from the guest's `__Host-` cookie. */
      cookie?: string;
      /** Best-effort client IP from CF-Connecting-IP for host-side rate limiting. */
      clientIp?: string;
      /** Optional request body UTF-8 string (JSON encrypted envelope). */
      body?: string;
    }
  | {
      type: 'sse_open';
      streamId: string;
      cookie?: string;
      clientIp?: string;
    }
  | {
      type: 'sse_close';
      streamId: string;
    };

export type HostToRelayFrame =
  | { type: 'pong'; at: number }
  | { type: 'host_ready'; shareId: string }
  | { type: 'host_ended'; reason?: string }
  | {
      type: 'res_head';
      reqId: string;
      status: number;
      contentType: string;
      /** Optional Set-Cookie header value (only allowed for `/join` or `/leave`). */
      setCookie?: string;
      retryAfter?: string;
    }
  | {
      type: 'res_chunk';
      reqId: string;
      seq: number;
      /** Base64url-encoded response body chunk (<= 512 KiB). */
      data: string;
    }
  | {
      type: 'res_end';
      reqId: string;
    }
  | {
      type: 'sse_event';
      streamId: string;
      /** JSON-serialized EncryptedEnvelope sent as SSE `data: ...\n\n`. */
      data: string;
    }
  | {
      type: 'sse_end';
      streamId: string;
      reason?: string;
    };
