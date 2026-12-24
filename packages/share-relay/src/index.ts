/**
 * Cloudflare Worker + `ShareRoom` Durable Object for Ember Remote Session Sharing.
 *
 * Security & cost design:
 * - Zero persistent storage of prompts, transcripts, or keys (memory-only WS routing).
 * - Host-live lifecycle: rooms exist only while the host's outbound WebSocket stays alive.
 * - Hard quotas: 64 KiB guest request cap, 10 concurrent SSE streams/room, 200 MiB/room byte cap,
 *   30s per-request deadline, 24h absolute room lifetime, and strict CSRF/Origin/CSP headers.
 * - Zero Cloudflare secrets in source: optional `RELAY_ACCESS_TOKEN` is read from Worker env secrets.
 */

interface CfWebSocketPair {
  0: WebSocket;
  1: WebSocket & { accept(): void };
}

declare const WebSocketPair: {
  new (): CfWebSocketPair;
};

interface DurableObjectId {
  toString(): string;
}

interface DurableObjectStub {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

interface DurableObjectNamespace {
  idFromName(name: string): DurableObjectId;
  get(id: DurableObjectId): DurableObjectStub;
}

interface DurableObjectState {
  storage: {
    setAlarm(scheduledTime: number): Promise<void>;
    deleteAlarm(): Promise<void>;
  };
}

interface Fetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface Env {
  SHARE_ROOMS: DurableObjectNamespace;
  ASSETS?: Fetcher;
  /** Optional Worker secret (`wrangler secret put RELAY_ACCESS_TOKEN`) to gate host room opens. */
  RELAY_ACCESS_TOKEN?: string;
}

type RelayToHostFrame =
  | { type: 'ping'; at: number }
  | {
      type: 'req';
      reqId: string;
      method: string;
      subpath: string;
      cookie?: string;
      clientIp?: string;
      body?: string;
    }
  | { type: 'sse_open'; streamId: string; cookie?: string; clientIp?: string }
  | { type: 'sse_close'; streamId: string };

type HostToRelayFrame =
  | { type: 'pong'; at: number }
  | { type: 'host_ready'; shareId: string }
  | { type: 'host_ended'; reason?: string }
  | {
      type: 'res_head';
      reqId: string;
      status: number;
      contentType: string;
      setCookie?: string;
      retryAfter?: string;
    }
  | { type: 'res_chunk'; reqId: string; seq: number; data: string }
  | { type: 'res_end'; reqId: string }
  | { type: 'sse_event'; streamId: string; data: string }
  | { type: 'sse_end'; streamId: string; reason?: string };

const SHARE_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const MAX_GUEST_REQUEST_BYTES = 64 * 1024;
const MAX_CONCURRENT_SSE = 10;
const MAX_ROOM_BYTES = 200 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_ROOM_LIFETIME_MS = 24 * 60 * 60 * 1000;
const HOST_GRACE_MS = 60_000;

const SECURITY_HEADERS: Record<string, string> = {
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

const GUEST_HTML_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; frame-ancestors 'none'";

const encoder = new TextEncoder();

const jsonResponse = (status: number, body: unknown, extra: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...SECURITY_HEADERS,
      ...extra,
    },
  });

const sha256Hex = async (text: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
};

const timingSafeEqualString = (a: string, b: string): boolean => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
};

const decodeBase64Url = (raw: string): Uint8Array => {
  const padded = raw.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (raw.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
};

const parseGuestCookie = (cookieHeader: string | null, shareId: string, secure: boolean): string | undefined => {
  if (!cookieHeader) return undefined;
  const preferred = secure ? `__Host-ember_share_${shareId}` : `ember_share_${shareId}`;
  const fallback = `ember_share_${shareId}`;
  let foundFallback: string | undefined;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const rawVal = part.slice(eq + 1).trim();
    if (!rawVal) continue;
    if (key === preferred) {
      try {
        return decodeURIComponent(rawVal);
      } catch {
        return undefined;
      }
    }
    if (!secure && key === fallback) {
      try {
        foundFallback = decodeURIComponent(rawVal);
      } catch {
        foundFallback = undefined;
      }
    }
  }
  return foundFallback;
};

const fallbackHtml = (title: string, message: string): Response =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>` +
      `<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#151413;color:#efece7;font:14px system-ui,sans-serif}main{max-width:400px;padding:24px;border:1px solid #2c2a26;border-radius:12px;background:#1b1a18}h1{font-size:17px;margin:0 0 8px}p{color:#9b958c;margin:0;line-height:1.5}</style>` +
      `</head><body><main><h1>${title}</h1><p>${message}</p></main></body></html>`,
    {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        ...SECURITY_HEADERS,
        'Content-Security-Policy': GUEST_HTML_CSP,
      },
    }
  );

type PendingReq = {
  resolve: (response: Response) => void;
  controller?: ReadableStreamDefaultController<Uint8Array>;
  headSent: boolean;
  expectedSeq: number;
  timer: ReturnType<typeof setTimeout>;
};

type ActiveSse = {
  controller: ReadableStreamDefaultController<Uint8Array>;
  closed: boolean;
};

export class ShareRoom {
  private hostWs: (WebSocket & { accept(): void }) | null = null;
  private hostSecretHash: string | null = null;
  private createdAt = 0;
  private ended = false;
  private endedReason = 'This shared session has ended.';
  private totalBytes = 0;
  private readonly pending = new Map<string, PendingReq>();
  private readonly streams = new Map<string, ActiveSse>();

  constructor(private readonly state: DurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const matchHost = /^\/host\/([^/]+)$/.exec(url.pathname);
    if (matchHost) {
      return this.handleHostConnect(request, matchHost[1]!);
    }

    const matchGuest = /^\/s\/([^/]+)(\/.*)$/.exec(url.pathname);
    if (!matchGuest) {
      return jsonResponse(404, { error: 'Not found' });
    }
    const shareId = matchGuest[1]!;
    const subpath = matchGuest[2]!;

    // Reject cross-site requests on all guest API/join/SSE paths.
    const secFetchSite = request.headers.get('sec-fetch-site');
    const origin = request.headers.get('origin');
    if (secFetchSite === 'cross-site' || (origin && origin !== url.origin)) {
      return jsonResponse(403, { error: 'Cross-site requests are not allowed for shared sessions.' });
    }

    if (this.ended) {
      return jsonResponse(410, { error: this.endedReason, code: 'share-ended' });
    }
    if (!this.hostWs) {
      return jsonResponse(503, {
        error: 'The host is offline. This shared session is paused while the host computer is away.',
        code: 'host-offline',
      });
    }
    if (this.createdAt > 0 && Date.now() - this.createdAt > MAX_ROOM_LIFETIME_MS) {
      this.endRoom('This shared session expired after 24 hours.');
      return jsonResponse(410, { error: this.endedReason, code: 'share-ended' });
    }
    if (this.totalBytes >= MAX_ROOM_BYTES) {
      this.endRoom('This shared session reached its relay transfer limit.');
      return jsonResponse(429, { error: this.endedReason, code: 'transfer-limit' });
    }

    const secure = url.protocol === 'https:';
    const cookie = parseGuestCookie(request.headers.get('cookie'), shareId, secure);
    const clientIp = request.headers.get('cf-connecting-ip') ?? request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();

    if (subpath === '/api/events' && request.method === 'GET') {
      return this.handleGuestSse(cookie, clientIp);
    }

    return this.handleGuestRpc(request, `${subpath}${url.search}`, cookie, clientIp);
  }

  async alarm(): Promise<void> {
    if (!this.hostWs || (this.createdAt > 0 && Date.now() - this.createdAt > MAX_ROOM_LIFETIME_MS)) {
      this.endRoom('This shared session has ended.');
    }
  }

  private async handleHostConnect(request: Request, shareId: string): Promise<Response> {
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return jsonResponse(426, { error: 'WebSocket upgrade required' });
    }
    const auth = request.headers.get('authorization') ?? '';
    const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (bearer.length < 32 || bearer.length > 256) {
      return jsonResponse(401, { error: 'Missing host credentials' });
    }
    if (this.ended) {
      return jsonResponse(410, { error: 'This share room has already ended' });
    }
    const incomingHash = await sha256Hex(bearer);
    if (this.hostSecretHash && !timingSafeEqualString(this.hostSecretHash, incomingHash)) {
      return jsonResponse(403, { error: 'Host credentials do not match this room' });
    }

    this.hostSecretHash = incomingHash;
    if (!this.createdAt) this.createdAt = Date.now();
    await this.state.storage.setAlarm(this.createdAt + MAX_ROOM_LIFETIME_MS);

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    server.accept();

    const previous = this.hostWs;
    this.hostWs = server;
    if (previous) {
      try {
        previous.close(1000, 'Replaced by newer host connection');
      } catch {
        // ignore
      }
    }

    server.addEventListener('message', (event) => {
      if (this.hostWs !== server) return;
      if (typeof event.data !== 'string') return;
      this.totalBytes += event.data.length;
      let frame: HostToRelayFrame;
      try {
        frame = JSON.parse(event.data) as HostToRelayFrame;
      } catch {
        return;
      }
      this.handleHostFrame(frame);
    });

    const onDisconnect = () => {
      if (this.hostWs !== server) return;
      this.hostWs = null;
      this.failPendingRequests(503, 'The host disconnected while answering. Try again once the host is back.', 'host-offline');
      this.closeAllStreams('host-offline');
      void this.state.storage.setAlarm(Date.now() + HOST_GRACE_MS);
    };

    server.addEventListener('close', onDisconnect);
    server.addEventListener('error', onDisconnect);

    this.sendToHost({ type: 'ping', at: Date.now() });
    void shareId;
    return new Response(null, { status: 101, webSocket: client } as ResponseInit & { webSocket: WebSocket });
  }

  private handleGuestSse(cookie: string | undefined, clientIp: string | undefined): Response {
    if (this.streams.size >= MAX_CONCURRENT_SSE) {
      return jsonResponse(429, { error: 'Too many active viewers on this shared session.' });
    }
    const streamId = crypto.randomUUID();
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.streams.set(streamId, { controller, closed: false });
        controller.enqueue(encoder.encode(':connected\n\n'));
        this.sendToHost({
          type: 'sse_open',
          streamId,
          ...(cookie ? { cookie } : {}),
          ...(clientIp ? { clientIp } : {}),
        });
      },
      cancel: () => {
        const entry = this.streams.get(streamId);
        if (entry) entry.closed = true;
        this.streams.delete(streamId);
        this.sendToHost({ type: 'sse_close', streamId });
      },
    });
    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store, no-transform',
        'X-Accel-Buffering': 'no',
        ...SECURITY_HEADERS,
      },
    });
  }

  private async handleGuestRpc(
    request: Request,
    subpath: string,
    cookie: string | undefined,
    clientIp: string | undefined
  ): Promise<Response> {
    let bodyText: string | undefined;
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      const buf = new Uint8Array(await request.arrayBuffer());
      if (buf.byteLength > MAX_GUEST_REQUEST_BYTES) {
        return jsonResponse(413, { error: 'Request body is too large.' });
      }
      this.totalBytes += buf.byteLength;
      bodyText = new TextDecoder().decode(buf);
    }

    const reqId = crypto.randomUUID();
    return new Promise<Response>((resolve) => {
      const timer = setTimeout(() => {
        const entry = this.pending.get(reqId);
        if (!entry) return;
        this.pending.delete(reqId);
        if (entry.headSent && entry.controller) {
          try {
            entry.controller.error(new Error('Host response timed out'));
          } catch {
            // ignore
          }
        } else {
          entry.resolve(jsonResponse(504, { error: 'The host did not answer in time.', code: 'host-timeout' }));
        }
      }, REQUEST_TIMEOUT_MS);

      this.pending.set(reqId, { resolve, headSent: false, expectedSeq: 0, timer });
      const sent = this.sendToHost({
        type: 'req',
        reqId,
        method: request.method,
        subpath,
        ...(cookie ? { cookie } : {}),
        ...(clientIp ? { clientIp } : {}),
        ...(bodyText !== undefined ? { body: bodyText } : {}),
      });
      if (!sent) {
        clearTimeout(timer);
        this.pending.delete(reqId);
        resolve(jsonResponse(503, { error: 'The host is offline.', code: 'host-offline' }));
      }
    });
  }

  private handleHostFrame(frame: HostToRelayFrame): void {
    if (frame.type === 'pong' || frame.type === 'host_ready') return;
    if (frame.type === 'host_ended') {
      this.endRoom(frame.reason || 'The host ended this shared session.');
      return;
    }
    if (frame.type === 'res_head') {
      const entry = this.pending.get(frame.reqId);
      if (!entry || entry.headSent) return;
      entry.headSent = true;
      const headers = new Headers({
        'Content-Type': frame.contentType || 'application/json; charset=utf-8',
        ...SECURITY_HEADERS,
      });
      if (frame.setCookie) headers.set('Set-Cookie', frame.setCookie);
      if (frame.retryAfter) headers.set('Retry-After', frame.retryAfter);
      const stream = new ReadableStream<Uint8Array>({
        start: (controller) => {
          entry.controller = controller;
        },
        cancel: () => {
          clearTimeout(entry.timer);
          this.pending.delete(frame.reqId);
        },
      });
      entry.resolve(new Response(stream, { status: frame.status, headers }));
      return;
    }
    if (frame.type === 'res_chunk') {
      const entry = this.pending.get(frame.reqId);
      if (!entry || !entry.headSent || !entry.controller) return;
      if (frame.seq !== entry.expectedSeq) {
        clearTimeout(entry.timer);
        this.pending.delete(frame.reqId);
        try {
          entry.controller.error(new Error('Out-of-order response chunk'));
        } catch {
          // ignore
        }
        return;
      }
      entry.expectedSeq += 1;
      try {
        entry.controller.enqueue(decodeBase64Url(frame.data));
      } catch {
        clearTimeout(entry.timer);
        this.pending.delete(frame.reqId);
      }
      return;
    }
    if (frame.type === 'res_end') {
      const entry = this.pending.get(frame.reqId);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.pending.delete(frame.reqId);
      if (entry.headSent && entry.controller) {
        try {
          entry.controller.close();
        } catch {
          // ignore
        }
      } else {
        entry.resolve(jsonResponse(502, { error: 'Host sent an incomplete response.' }));
      }
      return;
    }
    if (frame.type === 'sse_event') {
      const stream = this.streams.get(frame.streamId);
      if (!stream || stream.closed) return;
      try {
        stream.controller.enqueue(encoder.encode(`data: ${frame.data}\n\n`));
      } catch {
        stream.closed = true;
        this.streams.delete(frame.streamId);
      }
      return;
    }
    if (frame.type === 'sse_end') {
      const stream = this.streams.get(frame.streamId);
      if (!stream || stream.closed) return;
      stream.closed = true;
      this.streams.delete(frame.streamId);
      try {
        if (frame.reason) {
          stream.controller.enqueue(encoder.encode(`event: end\ndata: ${JSON.stringify({ reason: frame.reason })}\n\n`));
        }
        stream.controller.close();
      } catch {
        // ignore
      }
    }
  }

  private sendToHost(frame: RelayToHostFrame): boolean {
    if (!this.hostWs) return false;
    try {
      this.hostWs.send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  }

  private failPendingRequests(status: number, error: string, code: string): void {
    for (const [reqId, entry] of this.pending) {
      clearTimeout(entry.timer);
      this.pending.delete(reqId);
      if (entry.headSent && entry.controller) {
        try {
          entry.controller.error(new Error(error));
        } catch {
          // ignore
        }
      } else {
        entry.resolve(jsonResponse(status, { error, code }));
      }
    }
  }

  private closeAllStreams(reason: string): void {
    for (const [id, stream] of this.streams) {
      this.streams.delete(id);
      if (stream.closed) continue;
      stream.closed = true;
      try {
        stream.controller.enqueue(encoder.encode(`event: end\ndata: ${JSON.stringify({ reason })}\n\n`));
        stream.controller.close();
      } catch {
        // ignore
      }
    }
  }

  private endRoom(reason: string): void {
    this.ended = true;
    this.endedReason = reason;
    const ws = this.hostWs;
    this.hostWs = null;
    if (ws) {
      try {
        ws.close(1000, reason);
      } catch {
        // ignore
      }
    }
    this.failPendingRequests(410, reason, 'share-ended');
    this.closeAllStreams('share-ended');
    void this.state.storage.deleteAlarm();
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/health') {
      return jsonResponse(200, { ok: true, service: 'ember-share-relay', version: 1 });
    }

    // Host outbound WebSocket attachment: WSS /host/<shareId>
    const hostMatch = /^\/host\/([^/]+)$/.exec(url.pathname);
    if (hostMatch) {
      const shareId = hostMatch[1]!;
      if (!SHARE_ID_RE.test(shareId)) {
        return jsonResponse(400, { error: 'Invalid share identifier' });
      }
      if (env.RELAY_ACCESS_TOKEN) {
        const provided = request.headers.get('x-ember-relay-token') ?? '';
        if (!timingSafeEqualString(provided, env.RELAY_ACCESS_TOKEN)) {
          return jsonResponse(403, { error: 'Relay access token required' });
        }
      }
      const stub = env.SHARE_ROOMS.get(env.SHARE_ROOMS.idFromName(shareId));
      return stub.fetch(request);
    }

    // Guest entrypoint HTML: GET /s/<shareId> (served directly from Worker static assets!)
    const pageMatch = /^\/s\/([^/]+)\/?$/.exec(url.pathname);
    if (pageMatch && (request.method === 'GET' || request.method === 'HEAD')) {
      const shareId = pageMatch[1]!;
      if (!SHARE_ID_RE.test(shareId)) {
        return fallbackHtml('Invalid share link', 'This Ember share link is malformed. Ask the host for a fresh link.');
      }
      if (env.ASSETS) {
        const assetUrl = new URL('/guest.html', url.origin);
        const assetRes = await env.ASSETS.fetch(new Request(assetUrl.toString(), { method: request.method }));
        if (assetRes.ok) {
          const headers = new Headers(assetRes.headers);
          for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
          headers.set('Content-Security-Policy', GUEST_HTML_CSP);
          return new Response(assetRes.body, { status: assetRes.status, headers });
        }
      }
      return fallbackHtml(
        'Ember Shared Session',
        'The guest interface bundle has not been deployed to this relay yet. Run `bun run build:guest` before deploying.'
      );
    }

    // Guest API / Join / Leave / SSE: /s/<shareId>/(join|leave|api/*)
    const apiMatch = /^\/s\/([^/]+)\/(join|leave|api(?:\/.*)?)$/.exec(url.pathname);
    if (apiMatch) {
      const shareId = apiMatch[1]!;
      if (!SHARE_ID_RE.test(shareId)) {
        return jsonResponse(400, { error: 'Invalid share identifier' });
      }
      const stub = env.SHARE_ROOMS.get(env.SHARE_ROOMS.idFromName(shareId));
      return stub.fetch(request);
    }

    // Static assets (JS/CSS/icons for Guest SPA)
    if (env.ASSETS && (request.method === 'GET' || request.method === 'HEAD')) {
      const assetRes = await env.ASSETS.fetch(request);
      if (assetRes.status !== 404) {
        const headers = new Headers(assetRes.headers);
        headers.set('X-Content-Type-Options', 'nosniff');
        headers.set('Referrer-Policy', 'no-referrer');
        return new Response(assetRes.body, { status: assetRes.status, headers });
      }
    }

    if (url.pathname === '/') {
      return fallbackHtml(
        'Ember Shared Sessions',
        'Open a full shared session link from Ember Desktop to join a conversation.'
      );
    }

    return jsonResponse(404, { error: 'Not found' });
  },
};
