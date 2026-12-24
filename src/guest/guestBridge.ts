import {
  decryptBytes,
  decryptJson,
  deriveGuestSessionKey,
  deriveJoinCodeMaterial,
  deriveJoinKey,
  encryptJson,
  generateNonce,
  isEncryptedEnvelope,
  isValidRoomKey,
  isValidShareId,
  type ShareCryptoKey,
} from '../lib/shareCrypto';
import type { PiEntry, PiLive } from '../lib/piMapping';
import type { QuestionAnswers, QuestionRequest, ShareBotIdentity, SharePolicyMode } from '../types';

export type GuestSessionMeta = {
  shareId: string;
  title: string;
  botIdentity?: ShareBotIdentity;
  mode: SharePolicyMode;
  paused: boolean;
  maxPrompts: number | null;
  promptsUsed: number;
  remainingPrompts: number | null;
  guestName: string;
  busy: boolean;
  compacting: boolean;
  needsOwnerApproval: boolean;
  pendingApprovalCount: number;
  pendingQuestions: Array<{
    conversationId: string;
    key: string;
    questions?: QuestionRequest['questions'];
  }>;
  allowDocPreview: boolean;
  hostStatus: 'live' | 'offline' | 'ended';
};

export type GuestMessagesPayload = {
  entries: PiEntry[];
  next: unknown;
  docs: { 'pi.live'?: PiLive } | null;
  session: GuestSessionMeta;
};

export type GuestLiveEvent =
  | { type: 'connected'; paused: boolean; mode: SharePolicyMode; maxPrompts: number | null; promptsUsed: number; remainingPrompts: number | null }
  | { type: 'kiln_hint'; eventType: string; deltas?: unknown }
  | { type: 'share_status'; reason: string; paused: boolean; mode: SharePolicyMode; maxPrompts: number | null; promptsUsed: number; remainingPrompts: number | null; allowDocPreview: boolean }
  | { type: 'share_ended'; reason: string }
  | { type: 'host_offline'; reason: string };

export class GuestShareError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'GuestShareError';
    this.status = status;
    this.code = code;
  }
}

const roomKeyStorageKey = (shareId: string): string => `ember.share.roomKey:${shareId}`;

/**
 * Extract `shareId` from `/s/<shareId>` and `roomKey` from `#k=<roomKey>`.
 * Immediately strips `#k=` from `location.hash` via `history.replaceState` and saves it in
 * tab-scoped `sessionStorage` so it survives a refresh without sitting in the URL bar or history.
 */
export const readShareBootstrap = (): { shareId: string; roomKey: string } | { error: string } => {
  const match = /^\/s\/([^/]+)\/?$/.exec(window.location.pathname);
  const rawShareId = match ? decodeURIComponent(match[1]!) : '';
  if (!isValidShareId(rawShareId)) {
    return { error: 'This share link is incomplete or malformed. Ask the session owner for a fresh link.' };
  }

  let roomKey = '';
  if (window.location.hash) {
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const fromHash = hashParams.get('k')?.trim() ?? '';
    if (fromHash) {
      roomKey = fromHash;
      try {
        window.sessionStorage.setItem(roomKeyStorageKey(rawShareId), roomKey);
      } catch {
        // private browsing fallback: keep in memory for this load
      }
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  }

  if (!roomKey) {
    try {
      roomKey = window.sessionStorage.getItem(roomKeyStorageKey(rawShareId)) ?? '';
    } catch {
      roomKey = '';
    }
  }

  if (!isValidRoomKey(roomKey)) {
    return {
      error: 'This share link is missing its end-to-end encryption key (#k=...). Ask the session owner to copy the full link from Ember.',
    };
  }

  return { shareId: rawShareId, roomKey };
};

const parseErrorBody = async (res: Response): Promise<{ error: string; code?: string }> => {
  try {
    const data = (await res.json()) as { error?: unknown; code?: unknown };
    if (typeof data.error === 'string' && data.error.trim()) {
      return {
        error: data.error,
        ...(typeof data.code === 'string' ? { code: data.code } : {}),
      };
    }
  } catch {
    // ignore
  }
  if (res.status === 410) {
    return { error: 'This shared session has ended.', code: 'share-ended' };
  }
  if (res.status === 503) {
    return { error: 'The host computer is offline right now. Waiting for it to reconnect.', code: 'host-offline' };
  }
  return { error: 'Ember could not reach the shared session right now. Try again in a moment.' };
};

/**
 * Browser-side E2EE client for a single shared Ember session.
 * Never talks to Kiln directly; all API payloads and inline screenshots are decrypted locally
 * with WebCrypto AES-256-GCM using the key derived from `#k=` (+ optional join code).
 */
export class GuestShareClient {
  readonly shareId: string;
  private readonly roomKey: string;
  private guestId = '';
  private sessionKey: ShareCryptoKey | null = null;
  private nextC2hSeq = 1;
  private lastH2cSeq = 0;
  private lastSseSeq = 0;
  private readonly blobUrls = new Map<string, string>();
  private readonly inflightImages = new Map<string, Promise<string | null>>();

  constructor(shareId: string, roomKey: string) {
    this.shareId = shareId;
    this.roomKey = roomKey;
  }

  private apiUrl(subpath: string): string {
    return `/s/${encodeURIComponent(this.shareId)}${subpath}`;
  }

  async join(guestName: string, joinCode?: string): Promise<GuestSessionMeta> {
    const joinKey = await deriveJoinKey(this.roomKey, this.shareId);
    const guestNonce = generateNonce();
    const trimmedCode = joinCode?.trim() ?? '';

    const envelope = await encryptJson({
      key: joinKey,
      shareId: this.shareId,
      guestId: 'join',
      dir: 'join-req',
      seq: 0,
      route: '/join',
      value: {
        guestName: guestName.trim(),
        ...(trimmedCode ? { joinCode: trimmedCode } : {}),
        guestNonce,
      },
    });

    const res = await fetch(this.apiUrl('/join'), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(envelope),
    });

    if (!res.ok) {
      const err = await parseErrorBody(res);
      throw new GuestShareError(err.error, res.status, err.code);
    }

    const resEnvelope = (await res.json()) as unknown;
    if (!isEncryptedEnvelope(resEnvelope)) {
      throw new GuestShareError('Received an unexpected join response from the host.', 502);
    }

    const { value } = await decryptJson<{
      guestId: string;
      hostNonce: string;
      session: GuestSessionMeta;
    }>({
      key: joinKey,
      shareId: this.shareId,
      guestId: 'join',
      expectedDir: 'join-res',
      route: '/join',
      envelope: resEnvelope,
    });

    const joinCodeMaterial = trimmedCode
      ? await deriveJoinCodeMaterial(trimmedCode, this.shareId)
      : undefined;

    this.guestId = value.guestId;
    this.nextC2hSeq = 1;
    this.lastH2cSeq = 0;
    this.lastSseSeq = 0;
    this.sessionKey = await deriveGuestSessionKey({
      roomKey: this.roomKey,
      shareId: this.shareId,
      guestId: value.guestId,
      guestNonce,
      hostNonce: value.hostNonce,
      ...(joinCodeMaterial ? { joinCodeMaterial } : {}),
    });

    return value.session;
  }

  async leave(): Promise<void> {
    if (!this.sessionKey || !this.guestId) return;
    try {
      await fetch(this.apiUrl('/leave'), {
        method: 'POST',
        credentials: 'same-origin',
      });
    } catch {
      // ignore
    }
    this.sessionKey = null;
    this.guestId = '';
  }

  dispose(): void {
    for (const url of this.blobUrls.values()) {
      URL.revokeObjectURL(url);
    }
    this.blobUrls.clear();
    this.inflightImages.clear();
  }

  private async encryptedGet<T>(subpath: string, routeForAad: string): Promise<T> {
    if (!this.sessionKey || !this.guestId) {
      throw new GuestShareError('Join the session first.', 401);
    }
    const res = await fetch(this.apiUrl(subpath), {
      method: 'GET',
      credentials: 'same-origin',
    });
    const raw = (await res.json().catch(() => null)) as unknown;
    if (isEncryptedEnvelope(raw)) {
      const { seq, value } = await decryptJson<T & { error?: string; code?: string }>({
        key: this.sessionKey,
        shareId: this.shareId,
        guestId: this.guestId,
        expectedDir: 'h2c',
        route: routeForAad,
        envelope: raw,
        minSeq: this.lastH2cSeq + 1,
      });
      this.lastH2cSeq = seq;
      if (!res.ok) {
        throw new GuestShareError(value.error || 'Request failed.', res.status, value.code);
      }
      return value;
    }
    if (!res.ok) {
      const rec = (raw && typeof raw === 'object' ? raw : {}) as { error?: string; code?: string };
      throw new GuestShareError(
        rec.error || (res.status === 410 ? 'This shared session has ended.' : 'The host is offline right now.'),
        res.status,
        rec.code
      );
    }
    throw new GuestShareError('Received an unencrypted response from the relay.', 502);
  }

  private async encryptedPost<T>(subpath: string, body: unknown): Promise<T> {
    if (!this.sessionKey || !this.guestId) {
      throw new GuestShareError('Join the session first.', 401);
    }
    const seq = this.nextC2hSeq++;
    const envelope = await encryptJson({
      key: this.sessionKey,
      shareId: this.shareId,
      guestId: this.guestId,
      dir: 'c2h',
      seq,
      route: subpath,
      value: body,
    });
    const res = await fetch(this.apiUrl(subpath), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(envelope),
    });
    const raw = (await res.json().catch(() => null)) as unknown;
    if (isEncryptedEnvelope(raw)) {
      const { seq: resSeq, value } = await decryptJson<T & { error?: string; code?: string }>({
        key: this.sessionKey,
        shareId: this.shareId,
        guestId: this.guestId,
        expectedDir: 'h2c',
        route: subpath,
        envelope: raw,
        minSeq: this.lastH2cSeq + 1,
      });
      this.lastH2cSeq = resSeq;
      if (!res.ok) {
        throw new GuestShareError(value.error || 'Could not complete that action.', res.status, value.code);
      }
      return value;
    }
    if (!res.ok) {
      const rec = (raw && typeof raw === 'object' ? raw : {}) as { error?: string; code?: string };
      throw new GuestShareError(rec.error || 'Could not reach the host.', res.status, rec.code);
    }
    throw new GuestShareError('Received an unencrypted response from the relay.', 502);
  }

  getSession(): Promise<GuestSessionMeta> {
    return this.encryptedGet<GuestSessionMeta>('/api/session', '/api/session');
  }

  async getMessages(limit = 200): Promise<GuestMessagesPayload> {
    const payload = await this.encryptedGet<GuestMessagesPayload>(
      `/api/messages?limit=${limit}`,
      '/api/messages'
    );
    const hydratedEntries = await this.hydrateEntryImages(payload.entries);
    return { ...payload, entries: hydratedEntries };
  }

  submitPrompt(text: string, requestId?: string): Promise<{
    ok: boolean;
    promptsUsed: number;
    maxPrompts: number | null;
    remainingPrompts: number | null;
  }> {
    return this.encryptedPost('/api/messages', {
      text,
      ...(requestId ? { requestId } : {}),
    });
  }

  replyQuestion(key: string, answers: QuestionAnswers): Promise<{ ok: boolean }> {
    return this.encryptedPost(`/api/questions/${encodeURIComponent(key)}/reply`, { answers });
  }

  private async fetchDecryptedImageUrl(entryId: number, index: number): Promise<string | null> {
    const cacheKey = `${entryId}:${index}`;
    const existing = this.blobUrls.get(cacheKey);
    if (existing) return existing;
    const inflight = this.inflightImages.get(cacheKey);
    if (inflight) return inflight;

    const load = (async (): Promise<string | null> => {
      if (!this.sessionKey || !this.guestId) return null;
      const route = `/api/images/${entryId}/${index}`;
      try {
        const res = await fetch(this.apiUrl(route), {
          method: 'GET',
          credentials: 'same-origin',
        });
        if (!res.ok) return null;
        const body = (await res.json()) as { mime?: string; envelope?: unknown };
        if (!body || !isEncryptedEnvelope(body.envelope)) return null;
        const { seq, plaintext } = await decryptBytes({
          key: this.sessionKey,
          shareId: this.shareId,
          guestId: this.guestId,
          expectedDir: 'h2c',
          route,
          envelope: body.envelope,
          minSeq: this.lastH2cSeq + 1,
        });
        this.lastH2cSeq = seq;
        const copy = new Uint8Array(new ArrayBuffer(plaintext.byteLength));
        copy.set(plaintext);
        const blob = new Blob([copy], { type: body.mime || 'image/png' });
        const objectUrl = URL.createObjectURL(blob);
        this.blobUrls.set(cacheKey, objectUrl);
        return objectUrl;
      } catch {
        return null;
      } finally {
        this.inflightImages.delete(cacheKey);
      }
    })();

    this.inflightImages.set(cacheKey, load);
    return load;
  }

  private async hydrateEntryImages(entries: PiEntry[]): Promise<PiEntry[]> {
    const refTasks: Array<{ entryId: number; index: number }> = [];
    for (const entry of entries) {
      for (const message of entry.model ?? []) {
        if (!Array.isArray(message.content)) continue;
        for (const block of message.content) {
          const rec = block as { type?: unknown; entryId?: unknown; index?: unknown };
          if (rec.type === 'image-ref' && typeof rec.entryId === 'number' && typeof rec.index === 'number') {
            refTasks.push({ entryId: rec.entryId, index: rec.index });
          }
        }
      }
    }
    if (refTasks.length === 0) return entries;

    await Promise.all(refTasks.map(({ entryId, index }) => this.fetchDecryptedImageUrl(entryId, index)));

    return entries.map((entry) => {
      if (!Array.isArray(entry.model)) return entry;
      let changed = false;
      const model = entry.model.map((message) => {
        if (!Array.isArray(message.content)) return message;
        let msgChanged = false;
        const content = message.content.map((block) => {
          const rec = block as { type?: unknown; entryId?: unknown; index?: unknown; mimeType?: unknown };
          if (rec.type !== 'image-ref' || typeof rec.entryId !== 'number' || typeof rec.index !== 'number') {
            return block;
          }
          const url = this.blobUrls.get(`${rec.entryId}:${rec.index}`);
          if (!url) return block;
          msgChanged = true;
          changed = true;
          return {
            type: 'image',
            mimeType: typeof rec.mimeType === 'string' ? rec.mimeType : 'image/png',
            url,
          };
        });
        return msgChanged ? { ...message, content } : message;
      });
      return changed ? { ...entry, model } : entry;
    });
  }

  subscribeEvents(onEvent: (event: GuestLiveEvent) => void): () => void {
    if (!this.sessionKey || !this.guestId) return () => {};
    let closed = false;
    let source: EventSource | null = null;
    let reconnectTimer: number | null = null;

    const connect = () => {
      if (closed) return;
      source = new EventSource(this.apiUrl('/api/events'), { withCredentials: true });
      source.onmessage = (msg) => {
        if (!this.sessionKey || !this.guestId) return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(msg.data) as unknown;
        } catch {
          return;
        }
        if (!isEncryptedEnvelope(parsed)) return;
        void decryptJson<GuestLiveEvent>({
          key: this.sessionKey,
          shareId: this.shareId,
          guestId: this.guestId,
          expectedDir: 'sse',
          route: '/api/events',
          envelope: parsed,
          minSeq: this.lastSseSeq + 1,
        })
          .then(({ seq, value }) => {
            this.lastSseSeq = seq;
            onEvent(value);
          })
          .catch(() => {
            // ignore out-of-order or stale frame across reconnect
          });
      };
      source.addEventListener('end', (ev) => {
        let reason = 'This shared session has ended.';
        try {
          const parsed = JSON.parse((ev as MessageEvent).data) as { reason?: string };
          if (parsed.reason) reason = parsed.reason;
        } catch {
          // ignore
        }
        source?.close();
        source = null;
        if (reason === 'host-offline') {
          onEvent({
            type: 'host_offline',
            reason: 'The host computer went offline. Reconnecting automatically when it returns.',
          });
          if (!closed) {
            reconnectTimer = window.setTimeout(connect, 3_000);
          }
        } else {
          onEvent({ type: 'share_ended', reason });
          closed = true;
        }
      });
      source.onerror = () => {
        source?.close();
        source = null;
        if (!closed) {
          reconnectTimer = window.setTimeout(connect, 3_000);
        }
      };
    };

    connect();

    return () => {
      closed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      source?.close();
    };
  }
}
