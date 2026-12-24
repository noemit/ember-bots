import { randomUUID, timingSafeEqual } from 'node:crypto';
import {
  decryptJson,
  deriveGuestSessionKey,
  deriveJoinCodeMaterial,
  deriveJoinKey,
  encryptBytes,
  encryptJson,
  generateHostSecret,
  generateNonce,
  generateRoomKey,
  generateShareId,
  isEncryptedEnvelope,
  type EncryptedEnvelope,
  type ShareCryptoKey,
} from './shareCrypto';
import {
  ShareRelayClient,
  type HostResponsePayload,
  type HostSseStream,
  type RelayConnectionStatus,
  type RelayReqFrame,
  type RelaySseOpenFrame,
  type ShareRelaySocketFactory,
} from './shareRelayClient';

export type SharePolicyMode = 'owner-approved' | 'chat-only' | 'keep-current';

export type ShareBotIdentity = {
  title?: string;
  colorIndex?: number;
  shapeSeed?: string;
  blobStyle?: string;
};

export type SessionShareSnapshot = {
  shareId: string;
  endpointId: string;
  sessionId: string;
  url: string;
  mode: SharePolicyMode;
  maxPrompts: number | null;
  promptsUsed: number;
  paused: boolean;
  connectedGuests: number;
  guestNames: string[];
  relayStatus: RelayConnectionStatus;
  hasJoinCode: boolean;
  allowDocPreview: boolean;
  createdAt: number;
};

export type CreateSessionShareInput = {
  endpointId: string;
  sessionId: string;
  title?: string;
  botIdentity?: ShareBotIdentity;
  mode?: SharePolicyMode;
  maxPrompts?: number | null;
  joinCode?: string;
  allowDocPreview?: boolean;
};

export type UpdateSessionShareInput = {
  shareId: string;
  mode?: SharePolicyMode;
  maxPrompts?: number | null;
  addPrompts?: number;
  paused?: boolean;
  allowDocPreview?: boolean;
};

export type SharePiClient = {
  request: (
    endpointId: string,
    path: string,
    init?: { method?: string; body?: unknown }
  ) => Promise<{ ok: boolean; status: number; data: unknown }>;
  requestBinary: (
    endpointId: string,
    path: string
  ) => Promise<{ ok: boolean; status: number; bytes?: Uint8Array; contentType?: string; error?: string }>;
};

export type ShareEventListener = (event: {
  instanceId: string;
  type: string;
  sessionId?: string;
  deltas?: unknown;
}) => void;

export type SessionShareManagerOptions = {
  piClient: SharePiClient;
  subscribeEvents: (listener: ShareEventListener) => () => void;
  getRelayBaseUrl: () => string;
  getRelayAccessToken?: () => string | undefined;
  onChange?: (snapshots: SessionShareSnapshot[]) => void;
  createSocket?: ShareRelaySocketFactory;
};

export const DEFAULT_SHARE_RELAY_URL = 'https://share.getemberbots.com';

const MAX_JOIN_ATTEMPTS_PER_WINDOW = 8;
const JOIN_WINDOW_MS = 10 * 60 * 1_000;
const MAX_PROMPTS_PER_MIN = 6;
const PROMPT_WINDOW_MS = 60_000;
const MAX_GUEST_PROMPT_BYTES = 16 * 1024;
const MAX_GUEST_NAME_LEN = 48;
const MAX_GUESTS_PER_SHARE = 16;

const utf8Encode = (value: string): Uint8Array => new TextEncoder().encode(value);

const jsonResponse = (
  status: number,
  body: unknown,
  extras?: { setCookie?: string; retryAfter?: string }
): HostResponsePayload => ({
  status,
  contentType: 'application/json; charset=utf-8',
  ...(extras?.setCookie ? { setCookie: extras.setCookie } : {}),
  ...(extras?.retryAfter ? { retryAfter: extras.retryAfter } : {}),
  body: utf8Encode(JSON.stringify(body)),
});

export const normalizeShareRelayUrl = (raw: unknown): string => {
  const candidate = typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : DEFAULT_SHARE_RELAY_URL;
  try {
    const parsed = new URL(candidate);
    const isLocal = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '::1';
    if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && isLocal)) {
      return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
    }
  } catch {
    // fall through
  }
  return DEFAULT_SHARE_RELAY_URL;
};

const isSharePolicyMode = (value: unknown): value is SharePolicyMode =>
  value === 'owner-approved' || value === 'chat-only' || value === 'keep-current';

const normalizeMaxPrompts = (raw: unknown): number | null => {
  if (raw === null) return null;
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= 10_000) {
    return raw;
  }
  return 25;
};

const sanitizeGuestName = (raw: unknown): string => {
  if (typeof raw !== 'string') return '';
  const cleaned = raw
    // eslint-disable-next-line no-control-regex -- stripping control characters from guest display name
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, MAX_GUEST_NAME_LEN);
};

const guestCookieHeader = (
  shareId: string,
  guestToken: string,
  secure: boolean,
  clear = false
): string => {
  const name = secure ? `__Host-ember_share_${shareId}` : `ember_share_${shareId}`;
  const attrs = [
    `${name}=${clear ? '' : encodeURIComponent(guestToken)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    ...(secure ? ['Secure'] : []),
    ...(clear ? ['Max-Age=0'] : []),
  ];
  return attrs.join('; ');
};

type GuestSession = {
  guestId: string;
  guestToken: string;
  guestName: string;
  sessionKey: ShareCryptoKey;
  lastC2hSeq: number;
  nextH2cSeq: number;
  nextSseSeq: number;
  promptTimestamps: number[];
  sseStreams: Map<string, HostSseStream>;
  lastSeenAt: number;
};

type ActiveShare = {
  shareId: string;
  endpointId: string;
  sessionId: string;
  title: string;
  botIdentity: ShareBotIdentity;
  relayBaseUrl: string;
  roomKey: string;
  joinKey: ShareCryptoKey;
  hostSecret: string;
  joinCodeMaterial?: Uint8Array;
  mode: SharePolicyMode;
  maxPrompts: number | null;
  promptsUsed: number;
  paused: boolean;
  allowDocPreview: boolean;
  createdAt: number;
  relayClient: ShareRelayClient;
  /** Keyed by opaque guestToken carried in the HttpOnly guest cookie. */
  guestsByToken: Map<string, GuestSession>;
  joinAttempts: Map<string, number[]>;
  streamOwners: Map<string, string>;
  stopped: boolean;
};

const isSafeIdSegment = (value: string): boolean => /^[a-zA-Z0-9_-]{1,128}$/.test(value);

/**
 * Host-live E2EE remote session sharing manager (runs in Electron main process).
 * Holds all share state and keys in memory only; quitting Ember tears down every share and
 * resets Kiln's `SharePolicyDoc`.
 */
export class SessionShareManager {
  private readonly opts: SessionShareManagerOptions;
  private readonly shares = new Map<string, ActiveShare>();
  private readonly unsubscribeEvents: () => void;

  constructor(opts: SessionShareManagerOptions) {
    this.opts = opts;
    this.unsubscribeEvents = opts.subscribeEvents((event) => {
      this.handleKilnEvent(event);
    });
  }

  list(): SessionShareSnapshot[] {
    return [...this.shares.values()]
      .filter((share) => !share.stopped)
      .map((share) => this.snapshotOf(share));
  }

  getBySession(endpointId: string, sessionId: string): SessionShareSnapshot | null {
    for (const share of this.shares.values()) {
      if (!share.stopped && share.endpointId === endpointId && share.sessionId === sessionId) {
        return this.snapshotOf(share);
      }
    }
    return null;
  }

  async create(input: CreateSessionShareInput): Promise<SessionShareSnapshot> {
    const endpointId = String(input.endpointId ?? '').trim();
    const sessionId = String(input.sessionId ?? '').trim();
    if (!endpointId || !sessionId || !/^\d+$/.test(sessionId)) {
      throw new Error('Choose a valid Kiln session to share.');
    }

    for (const existing of this.shares.values()) {
      if (!existing.stopped && existing.endpointId === endpointId && existing.sessionId === sessionId) {
        return this.snapshotOf(existing);
      }
    }

    const mode: SharePolicyMode = isSharePolicyMode(input.mode) ? input.mode : 'owner-approved';
    const maxPrompts = input.maxPrompts === undefined ? 25 : normalizeMaxPrompts(input.maxPrompts);
    const allowDocPreview = input.allowDocPreview === true;
    const rawJoinCode = typeof input.joinCode === 'string' ? input.joinCode.trim() : '';
    const relayBaseUrl = normalizeShareRelayUrl(this.opts.getRelayBaseUrl());

    const shareId = generateShareId();
    const roomKey = generateRoomKey();
    const hostSecret = generateHostSecret();
    const joinKey = await deriveJoinKey(roomKey, shareId);
    const joinCodeMaterial = rawJoinCode
      ? await deriveJoinCodeMaterial(rawJoinCode, shareId)
      : undefined;

    // Push share-policy guardrail to Kiln BEFORE opening the relay room so no guest can race it.
    const policyRes = await this.opts.piClient.request(
      endpointId,
      `/conversations/${sessionId}/share-policy`,
      {
        method: 'PUT',
        body: { active: true, mode, shareId },
      }
    );
    if (!policyRes.ok) {
      throw new Error(
        'Ember could not activate share safety rules on this Kiln host. Update Kiln or check the connection and try again.'
      );
    }

    const share: ActiveShare = {
      shareId,
      endpointId,
      sessionId,
      title: input.title?.trim() || 'Shared session',
      botIdentity: input.botIdentity ?? {},
      relayBaseUrl,
      roomKey,
      joinKey,
      hostSecret,
      joinCodeMaterial,
      mode,
      maxPrompts,
      promptsUsed: 0,
      paused: false,
      allowDocPreview,
      createdAt: Date.now(),
      relayClient: null as unknown as ShareRelayClient,
      guestsByToken: new Map(),
      joinAttempts: new Map(),
      streamOwners: new Map(),
      stopped: false,
    };

    const relayClient = new ShareRelayClient({
      relayBaseUrl,
      shareId,
      hostSecret,
      relayAccessToken: this.opts.getRelayAccessToken?.(),
      createSocket: this.opts.createSocket,
      onRequest: (frame) => this.handleRelayRequest(share, frame),
      onSseOpen: (frame, stream) => this.handleSseOpen(share, frame, stream),
      onSseClose: (streamId) => this.handleSseClose(share, streamId),
      onStatusChange: () => {
        this.emitChange();
      },
    });
    share.relayClient = relayClient;
    this.shares.set(shareId, share);
    relayClient.start();
    this.emitChange();
    return this.snapshotOf(share);
  }

  async update(input: UpdateSessionShareInput): Promise<SessionShareSnapshot> {
    const share = this.shares.get(input.shareId);
    if (!share || share.stopped) {
      throw new Error('This shared session is no longer active.');
    }

    let modeChanged = false;
    if (input.mode !== undefined && isSharePolicyMode(input.mode) && input.mode !== share.mode) {
      const policyRes = await this.opts.piClient.request(
        share.endpointId,
        `/conversations/${share.sessionId}/share-policy`,
        {
          method: 'PUT',
          body: { active: true, mode: input.mode, shareId: share.shareId },
        }
      );
      if (!policyRes.ok) {
        throw new Error('Ember could not update the share tool policy on Kiln. Try again.');
      }
      share.mode = input.mode;
      modeChanged = true;
    }

    if (input.maxPrompts !== undefined) {
      share.maxPrompts = normalizeMaxPrompts(input.maxPrompts);
    }
    if (typeof input.addPrompts === 'number' && Number.isInteger(input.addPrompts) && input.addPrompts > 0) {
      if (share.maxPrompts !== null) {
        share.maxPrompts = Math.min(10_000, share.maxPrompts + input.addPrompts);
      }
    }
    if (typeof input.paused === 'boolean') {
      share.paused = input.paused;
    }
    if (typeof input.allowDocPreview === 'boolean') {
      share.allowDocPreview = input.allowDocPreview;
    }

    this.emitChange();
    void this.pushShareStatusToGuests(share, modeChanged ? 'policy_updated' : 'status_updated');
    return this.snapshotOf(share);
  }

  async stop(shareId: string, reason = 'The session owner stopped sharing this conversation.'): Promise<boolean> {
    const share = this.shares.get(shareId);
    if (!share || share.stopped) return false;
    share.stopped = true;
    this.shares.delete(shareId);

    await this.pushEncryptedEventToAllGuests(share, { type: 'share_ended', reason }).catch(() => {});
    for (const guest of share.guestsByToken.values()) {
      for (const stream of guest.sseStreams.values()) {
        stream.close(reason);
      }
      guest.sseStreams.clear();
    }
    share.guestsByToken.clear();
    share.streamOwners.clear();
    share.relayClient.stop(reason);

    await this.opts.piClient
      .request(share.endpointId, `/conversations/${share.sessionId}/share-policy`, {
        method: 'PUT',
        body: { active: false },
      })
      .catch(() => {});

    this.emitChange();
    return true;
  }

  reconnectAll(): void {
    for (const share of this.shares.values()) {
      if (!share.stopped) {
        share.relayClient.reconnectNow();
      }
    }
  }

  async dispose(): Promise<void> {
    this.unsubscribeEvents();
    const ids = [...this.shares.keys()];
    await Promise.all(
      ids.map((shareId) =>
        this.stop(shareId, 'Ember closed on the host computer, so sharing ended.')
      )
    );
  }

  private snapshotOf(share: ActiveShare): SessionShareSnapshot {
    return {
      shareId: share.shareId,
      endpointId: share.endpointId,
      sessionId: share.sessionId,
      url: `${share.relayBaseUrl}/s/${encodeURIComponent(share.shareId)}#k=${share.roomKey}`,
      mode: share.mode,
      maxPrompts: share.maxPrompts,
      promptsUsed: share.promptsUsed,
      paused: share.paused,
      connectedGuests: share.guestsByToken.size,
      guestNames: [...share.guestsByToken.values()].map((guest) => guest.guestName),
      relayStatus: share.relayClient.getStatus(),
      hasJoinCode: Boolean(share.joinCodeMaterial),
      allowDocPreview: share.allowDocPreview,
      createdAt: share.createdAt,
    };
  }

  private emitChange(): void {
    this.opts.onChange?.(this.list());
  }

  private handleKilnEvent(event: {
    instanceId: string;
    type: string;
    sessionId?: string;
    deltas?: unknown;
  }): void {
    for (const share of this.shares.values()) {
      if (share.stopped || share.guestsByToken.size === 0) continue;
      if (event.instanceId !== share.endpointId) continue;
      if (event.sessionId !== undefined && event.sessionId !== share.sessionId) continue;
      if (event.type.startsWith('pi:') || event.type === 'ember:stream-status') {
        void this.pushEncryptedEventToAllGuests(share, {
          type: 'kiln_hint',
          eventType: event.type,
          ...(event.deltas !== undefined ? { deltas: event.deltas } : {}),
        });
      }
    }
  }

  private async pushShareStatusToGuests(share: ActiveShare, reason: string): Promise<void> {
    await this.pushEncryptedEventToAllGuests(share, {
      type: 'share_status',
      reason,
      mode: share.mode,
      paused: share.paused,
      maxPrompts: share.maxPrompts,
      promptsUsed: share.promptsUsed,
      remainingPrompts:
        share.maxPrompts === null ? null : Math.max(0, share.maxPrompts - share.promptsUsed),
      allowDocPreview: share.allowDocPreview,
    });
  }

  private async pushEncryptedEventToAllGuests(share: ActiveShare, payload: unknown): Promise<void> {
    const tasks: Promise<void>[] = [];
    for (const guest of share.guestsByToken.values()) {
      if (guest.sseStreams.size === 0) continue;
      tasks.push(this.pushEncryptedEventToGuest(share, guest, payload));
    }
    await Promise.all(tasks);
  }

  private async pushEncryptedEventToGuest(
    share: ActiveShare,
    guest: GuestSession,
    payload: unknown
  ): Promise<void> {
    const seq = guest.nextSseSeq++;
    const envelope = await encryptJson({
      key: guest.sessionKey,
      shareId: share.shareId,
      guestId: guest.guestId,
      dir: 'sse',
      seq,
      route: '/api/events',
      value: payload,
    });
    const encoded = JSON.stringify(envelope);
    for (const [streamId, stream] of guest.sseStreams) {
      const ok = stream.send(encoded);
      if (!ok) {
        guest.sseStreams.delete(streamId);
        share.streamOwners.delete(streamId);
      }
    }
  }

  private async handleSseOpen(
    share: ActiveShare,
    frame: RelaySseOpenFrame,
    stream: HostSseStream
  ): Promise<void> {
    if (share.stopped) {
      stream.close('This shared session has ended.');
      return;
    }
    const guest = frame.cookie ? share.guestsByToken.get(frame.cookie) : undefined;
    if (!guest) {
      stream.close('Unauthorized guest session.');
      return;
    }
    guest.lastSeenAt = Date.now();
    guest.sseStreams.set(frame.streamId, stream);
    share.streamOwners.set(frame.streamId, guest.guestToken);
    await this.pushEncryptedEventToGuest(share, guest, {
      type: 'connected',
      shareId: share.shareId,
      mode: share.mode,
      paused: share.paused,
      maxPrompts: share.maxPrompts,
      promptsUsed: share.promptsUsed,
      remainingPrompts:
        share.maxPrompts === null ? null : Math.max(0, share.maxPrompts - share.promptsUsed),
    });
  }

  private handleSseClose(share: ActiveShare, streamId: string): void {
    const token = share.streamOwners.get(streamId);
    share.streamOwners.delete(streamId);
    if (!token) return;
    const guest = share.guestsByToken.get(token);
    guest?.sseStreams.delete(streamId);
  }

  private async handleRelayRequest(
    share: ActiveShare,
    frame: RelayReqFrame
  ): Promise<HostResponsePayload> {
    if (share.stopped) {
      return jsonResponse(410, { error: 'This shared session has ended.' });
    }

    const parsedUrl = new URL(frame.subpath, 'http://share.local');
    const pathname = parsedUrl.pathname;
    const method = frame.method.toUpperCase();

    if (method === 'POST' && pathname === '/join') {
      return this.handleJoin(share, frame);
    }

    const guest = frame.cookie ? share.guestsByToken.get(frame.cookie) : undefined;
    if (!guest) {
      return jsonResponse(401, {
        error: 'Your guest session expired or was not found. Rejoin the shared session to continue.',
      });
    }
    guest.lastSeenAt = Date.now();

    if (method === 'POST' && pathname === '/leave') {
      for (const stream of guest.sseStreams.values()) {
        stream.close('Left the shared session.');
      }
      for (const streamId of guest.sseStreams.keys()) {
        share.streamOwners.delete(streamId);
      }
      share.guestsByToken.delete(guest.guestToken);
      this.emitChange();
      const secure = share.relayBaseUrl.startsWith('https://');
      return this.encryptedJsonResponse(share, guest, pathname, 200, { ok: true }, {
        setCookie: guestCookieHeader(share.shareId, '', secure, true),
      });
    }

    if (method === 'GET' && pathname === '/api/session') {
      const payload = await this.buildSessionPayload(share, guest);
      return this.encryptedJsonResponse(share, guest, pathname, 200, payload);
    }

    if (method === 'GET' && pathname === '/api/messages') {
      const payload = await this.buildMessagesPayload(share, guest, parsedUrl.searchParams);
      return this.encryptedJsonResponse(share, guest, pathname, payload.status, payload.body);
    }

    const imageMatch = /^\/api\/images\/(\d+)\/(\d+)$/.exec(pathname);
    if (method === 'GET' && imageMatch) {
      return this.handleGuestImage(share, guest, pathname, imageMatch[1]!, imageMatch[2]!);
    }

    // Mutating guest routes require an authenticated E2EE c2h envelope with strictly increasing seq.
    if (method === 'POST') {
      let envelope: EncryptedEnvelope;
      try {
        const parsed = JSON.parse(frame.body ?? '') as unknown;
        if (!isEncryptedEnvelope(parsed)) throw new Error('Invalid envelope');
        envelope = parsed;
      } catch {
        return jsonResponse(400, { error: 'Encrypted guest payload is required.' });
      }

      let reqData: Record<string, unknown>;
      try {
        const decrypted = await decryptJson<Record<string, unknown>>({
          key: guest.sessionKey,
          shareId: share.shareId,
          guestId: guest.guestId,
          expectedDir: 'c2h',
          route: pathname,
          envelope,
          minSeq: guest.lastC2hSeq + 1,
        });
        guest.lastC2hSeq = decrypted.seq;
        reqData = decrypted.value;
      } catch {
        return jsonResponse(401, {
          error: 'Could not verify the encrypted guest request. Reload the page and rejoin.',
        });
      }

      if (pathname === '/api/messages') {
        const result = await this.handleGuestSubmit(share, guest, reqData);
        return this.encryptedJsonResponse(share, guest, pathname, result.status, result.body);
      }

      const questionMatch = /^\/api\/questions\/([^/]+)\/reply$/.exec(pathname);
      if (questionMatch) {
        const result = await this.handleGuestQuestionReply(share, questionMatch[1]!, reqData);
        return this.encryptedJsonResponse(share, guest, pathname, result.status, result.body);
      }
    }

    return this.encryptedJsonResponse(share, guest, pathname, 404, {
      error: 'That action is not available in a shared guest session.',
    });
  }

  private async encryptedJsonResponse(
    share: ActiveShare,
    guest: GuestSession,
    route: string,
    status: number,
    payload: unknown,
    extras?: { setCookie?: string; retryAfter?: string }
  ): Promise<HostResponsePayload> {
    const seq = guest.nextH2cSeq++;
    const envelope = await encryptJson({
      key: guest.sessionKey,
      shareId: share.shareId,
      guestId: guest.guestId,
      dir: 'h2c',
      seq,
      route,
      value: payload,
    });
    return jsonResponse(status, envelope, extras);
  }

  private async handleJoin(
    share: ActiveShare,
    frame: RelayReqFrame
  ): Promise<HostResponsePayload> {
    const now = Date.now();
    const ipKey = frame.clientIp || 'unknown';
    const recent = (share.joinAttempts.get(ipKey) ?? []).filter((ts) => now - ts < JOIN_WINDOW_MS);
    if (recent.length >= MAX_JOIN_ATTEMPTS_PER_WINDOW) {
      return jsonResponse(
        429,
        { error: 'Too many join attempts from this browser. Wait a few minutes and try again.' },
        { retryAfter: '600' }
      );
    }
    recent.push(now);
    share.joinAttempts.set(ipKey, recent);

    if (share.guestsByToken.size >= MAX_GUESTS_PER_SHARE) {
      return jsonResponse(429, {
        error: 'This shared session already has the maximum number of connected guests.',
      });
    }

    let envelope: EncryptedEnvelope;
    try {
      const parsed = JSON.parse(frame.body ?? '') as unknown;
      if (!isEncryptedEnvelope(parsed)) throw new Error('Invalid join envelope');
      envelope = parsed;
    } catch {
      return jsonResponse(400, { error: 'Encrypted join request is missing or malformed.' });
    }

    let joinPayload: { guestName?: unknown; joinCode?: unknown; guestNonce?: unknown };
    try {
      const decrypted = await decryptJson<{ guestName?: unknown; joinCode?: unknown; guestNonce?: unknown }>({
        key: share.joinKey,
        shareId: share.shareId,
        guestId: 'join',
        expectedDir: 'join-req',
        route: '/join',
        envelope,
      });
      joinPayload = decrypted.value;
    } catch {
      return jsonResponse(403, {
        error: 'This share link is missing its encryption key or the key did not match. Ask the session owner for the full link.',
      });
    }

    const guestName = sanitizeGuestName(joinPayload.guestName);
    if (!guestName) {
      return jsonResponse(400, { error: 'Enter your name before joining the session.' });
    }
    const guestNonce = typeof joinPayload.guestNonce === 'string' ? joinPayload.guestNonce.trim() : '';
    if (guestNonce.length < 32 || guestNonce.length > 128) {
      return jsonResponse(400, { error: 'Invalid handshake nonce. Reload the page and try again.' });
    }

    let providedJoinCodeMaterial: Uint8Array | undefined;
    if (share.joinCodeMaterial) {
      const code = typeof joinPayload.joinCode === 'string' ? joinPayload.joinCode.trim() : '';
      if (!code) {
        return jsonResponse(403, {
          error: 'This shared session requires a join code. Enter the code from the session owner.',
          code: 'join_code_required',
        });
      }
      providedJoinCodeMaterial = await deriveJoinCodeMaterial(code, share.shareId);
      if (
        providedJoinCodeMaterial.byteLength !== share.joinCodeMaterial.byteLength ||
        !timingSafeEqual(providedJoinCodeMaterial, share.joinCodeMaterial)
      ) {
        return jsonResponse(403, {
          error: 'That join code did not match. Check the code with the session owner and try again.',
          code: 'invalid_join_code',
        });
      }
    }

    const guestId = randomUUID();
    const guestToken = generateHostSecret();
    const hostNonce = generateNonce();
    const sessionKey = await deriveGuestSessionKey({
      roomKey: share.roomKey,
      shareId: share.shareId,
      guestId,
      guestNonce,
      hostNonce,
      ...(providedJoinCodeMaterial ? { joinCodeMaterial: providedJoinCodeMaterial } : {}),
    });

    const guest: GuestSession = {
      guestId,
      guestToken,
      guestName,
      sessionKey,
      lastC2hSeq: 0,
      nextH2cSeq: 1,
      nextSseSeq: 1,
      promptTimestamps: [],
      sseStreams: new Map(),
      lastSeenAt: now,
    };
    share.guestsByToken.set(guestToken, guest);
    this.emitChange();

    const sessionInfo = await this.buildSessionPayload(share, guest);
    const resEnvelope = await encryptJson({
      key: share.joinKey,
      shareId: share.shareId,
      guestId: 'join',
      dir: 'join-res',
      seq: 0,
      route: '/join',
      value: { guestId, hostNonce, session: sessionInfo },
    });
    const secure = share.relayBaseUrl.startsWith('https://');
    return jsonResponse(200, resEnvelope, {
      setCookie: guestCookieHeader(share.shareId, guestToken, secure, false),
    });
  }

  private async buildSessionPayload(share: ActiveShare, guest: GuestSession): Promise<Record<string, unknown>> {
    const [convRes, approvalsRes, questionsRes] = await Promise.all([
      this.opts.piClient.request(share.endpointId, `/conversations/${share.sessionId}`),
      this.opts.piClient.request(share.endpointId, '/approvals'),
      this.opts.piClient.request(share.endpointId, '/questions'),
    ]);

    const conv = convRes.ok && convRes.data && typeof convRes.data === 'object'
      ? (convRes.data as Record<string, unknown>)
      : {};
    const approvalsList =
      approvalsRes.ok && approvalsRes.data && typeof approvalsRes.data === 'object'
        ? ((approvalsRes.data as { approvals?: unknown[] }).approvals ?? [])
        : [];
    const pendingApprovalCount = approvalsList.filter(
      (item) =>
        item &&
        typeof item === 'object' &&
        String((item as { conversationId?: unknown }).conversationId) === share.sessionId
    ).length;

    const questionsList =
      questionsRes.ok && questionsRes.data && typeof questionsRes.data === 'object'
        ? ((questionsRes.data as { questions?: unknown[] }).questions ?? [])
        : [];
    const pendingQuestions = questionsList.filter(
      (item) =>
        item &&
        typeof item === 'object' &&
        String((item as { conversationId?: unknown }).conversationId) === share.sessionId
    );

    const title =
      typeof conv.title === 'string' && conv.title.trim() ? conv.title.trim() : share.title;

    return {
      shareId: share.shareId,
      title,
      botIdentity: share.botIdentity,
      mode: share.mode,
      paused: share.paused,
      maxPrompts: share.maxPrompts,
      promptsUsed: share.promptsUsed,
      remainingPrompts:
        share.maxPrompts === null ? null : Math.max(0, share.maxPrompts - share.promptsUsed),
      guestName: guest.guestName,
      busy: Boolean(conv.busy),
      compacting: Boolean(conv.compacting),
      needsOwnerApproval: pendingApprovalCount > 0,
      pendingApprovalCount,
      pendingQuestions,
      allowDocPreview: share.allowDocPreview,
      hostStatus: 'live',
    };
  }

  private async buildMessagesPayload(
    share: ActiveShare,
    guest: GuestSession,
    searchParams: URLSearchParams
  ): Promise<{ status: number; body: unknown }> {
    const query = new URLSearchParams();
    query.set('images', 'ref');
    query.set('docs', '1');
    const rawLimit = searchParams.get('limit');
    if (rawLimit && /^\d+$/.test(rawLimit)) {
      query.set('limit', String(Math.min(400, Math.max(1, Number(rawLimit)))));
    } else {
      query.set('limit', '200');
    }
    const rawSince = searchParams.get('since');
    if (rawSince && /^\d+$/.test(rawSince)) {
      query.set('since', rawSince);
    }

    const [entriesRes, sessionPayload] = await Promise.all([
      this.opts.piClient.request(
        share.endpointId,
        `/conversations/${share.sessionId}/entries?${query.toString()}`
      ),
      this.buildSessionPayload(share, guest),
    ]);

    if (!entriesRes.ok) {
      return {
        status: entriesRes.status || 502,
        body: { error: 'Ember could not load the conversation from the host right now. Retrying.' },
      };
    }

    const raw = (entriesRes.data ?? {}) as Record<string, unknown>;
    return {
      status: 200,
      body: {
        entries: Array.isArray(raw.entries) ? raw.entries : [],
        next: raw.next ?? null,
        docs: raw.docs ?? null,
        session: sessionPayload,
      },
    };
  }

  private async handleGuestImage(
    share: ActiveShare,
    guest: GuestSession,
    pathname: string,
    entryId: string,
    index: string
  ): Promise<HostResponsePayload> {
    const res = await this.opts.piClient.requestBinary(
      share.endpointId,
      `/conversations/${share.sessionId}/entries/${entryId}/images/${index}`
    );
    if (!res.ok || !res.bytes) {
      return this.encryptedJsonResponse(share, guest, pathname, res.status || 404, {
        error: res.error ?? 'That image is no longer available.',
      });
    }
    const seq = guest.nextH2cSeq++;
    const envelope = await encryptBytes({
      key: guest.sessionKey,
      shareId: share.shareId,
      guestId: guest.guestId,
      dir: 'h2c',
      seq,
      route: pathname,
      plaintext: res.bytes,
    });
    return jsonResponse(200, {
      mime: res.contentType ?? 'image/png',
      envelope,
    });
  }

  private async handleGuestSubmit(
    share: ActiveShare,
    guest: GuestSession,
    reqData: Record<string, unknown>
  ): Promise<{ status: number; body: unknown }> {
    if (share.paused) {
      return {
        status: 423,
        body: {
          error: 'The session owner paused new prompts for now. You can keep reading the conversation.',
          code: 'share_paused',
        },
      };
    }

    const text = typeof reqData.text === 'string' ? reqData.text.trim() : '';
    if (!text) {
      return { status: 400, body: { error: 'Write a message before sending.' } };
    }
    if (utf8Encode(text).byteLength > MAX_GUEST_PROMPT_BYTES) {
      return {
        status: 413,
        body: { error: 'That message is too long for a shared session (16 KB max). Shorten it and try again.' },
      };
    }

    const now = Date.now();
    guest.promptTimestamps = guest.promptTimestamps.filter((ts) => now - ts < PROMPT_WINDOW_MS);
    if (guest.promptTimestamps.length >= MAX_PROMPTS_PER_MIN) {
      return {
        status: 429,
        body: {
          error: 'You are sending prompts a little too quickly. Wait a few seconds and try again.',
          code: 'rate_limited',
        },
      };
    }

    if (share.maxPrompts !== null && share.promptsUsed >= share.maxPrompts) {
      return {
        status: 429,
        body: {
          error: 'This shared session reached its prompt limit. Ask the session owner to add more prompts.',
          code: 'prompt_limit_reached',
          promptsUsed: share.promptsUsed,
          maxPrompts: share.maxPrompts,
        },
      };
    }

    const requestId =
      typeof reqData.requestId === 'string' && reqData.requestId.trim().length > 0
        ? reqData.requestId.trim().slice(0, 120)
        : undefined;

    share.promptsUsed += 1;
    guest.promptTimestamps.push(now);

    const submitRes = await this.opts.piClient.request(
      share.endpointId,
      `/conversations/${share.sessionId}/submit`,
      {
        method: 'POST',
        body: {
          type: 'input',
          content: text,
          whenBusy: 'followUp',
          ...(requestId ? { requestId } : {}),
          guest: {
            name: guest.guestName,
            shareId: share.shareId,
          },
        },
      }
    );

    if (!submitRes.ok) {
      share.promptsUsed = Math.max(0, share.promptsUsed - 1);
      guest.promptTimestamps.pop();
      const upstreamError =
        submitRes.data &&
        typeof submitRes.data === 'object' &&
        typeof (submitRes.data as { error?: unknown }).error === 'string'
          ? (submitRes.data as { error: string }).error
          : 'Ember could not deliver your prompt to the agent right now. Try sending it again.';
      return {
        status: submitRes.status || 502,
        body: { error: upstreamError },
      };
    }

    this.emitChange();
    void this.pushShareStatusToGuests(share, 'prompt_submitted');
    return {
      status: 201,
      body: {
        ok: true,
        submission: submitRes.data,
        promptsUsed: share.promptsUsed,
        maxPrompts: share.maxPrompts,
        remainingPrompts:
          share.maxPrompts === null ? null : Math.max(0, share.maxPrompts - share.promptsUsed),
      },
    };
  }

  private async handleGuestQuestionReply(
    share: ActiveShare,
    key: string,
    reqData: Record<string, unknown>
  ): Promise<{ status: number; body: unknown }> {
    if (share.paused) {
      return {
        status: 423,
        body: { error: 'The session owner paused replies for now.' },
      };
    }
    if (!isSafeIdSegment(key)) {
      return { status: 400, body: { error: 'Invalid question identifier.' } };
    }
    const answers = reqData.answers;
    if (!Array.isArray(answers)) {
      return { status: 400, body: { error: 'Provide answers before replying.' } };
    }
    const res = await this.opts.piClient.request(
      share.endpointId,
      `/questions/${share.sessionId}/${encodeURIComponent(key)}/reply`,
      {
        method: 'POST',
        body: { answers },
      }
    );
    if (!res.ok) {
      return {
        status: res.status || 502,
        body: { error: 'Ember could not send that reply to the agent. Try again.' },
      };
    }
    return { status: 200, body: { ok: true } };
  }
}
