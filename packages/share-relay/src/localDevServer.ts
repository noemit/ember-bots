/**
 * Local in-process Bun HTTP + WebSocket relay server mirroring `ShareRoom` in `src/index.ts`.
 * Used by automated integration tests and local dev without needing Cloudflare network access.
 */

import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { HostToRelayFrame, RelayToHostFrame } from '../../../electron/shareCrypto';

const SHARE_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const MAX_GUEST_REQUEST_BYTES = 64 * 1024;
const MAX_CONCURRENT_SSE = 10;
const REQUEST_TIMEOUT_MS = 30_000;

const SECURITY_HEADERS: Record<string, string> = {
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

const encoder = new TextEncoder();

const jsonRes = (status: number, body: unknown, extra: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...SECURITY_HEADERS, ...extra },
  });

const sha256Buf = (value: string): Buffer => createHash('sha256').update(value, 'utf8').digest();

const parseGuestCookie = (cookieHeader: string | null, shareId: string, secure: boolean): string | undefined => {
  if (!cookieHeader) return undefined;
  const names = secure ? [`__Host-ember_share_${shareId}`] : [`__Host-ember_share_${shareId}`, `ember_share_${shareId}`];
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const raw = part.slice(eq + 1).trim();
    if (!raw || !names.includes(key)) continue;
    try {
      return decodeURIComponent(raw);
    } catch {
      return undefined;
    }
  }
  return undefined;
};

type WsSocket = {
  data: { shareId: string; secretHash: Buffer };
  send(data: string): void;
  close(code?: number, reason?: string): void;
};

type PendingReq = {
  resolve: (response: Response) => void;
  controller?: ReadableStreamDefaultController<Uint8Array>;
  headSent: boolean;
  expectedSeq: number;
  timer: ReturnType<typeof setTimeout>;
};

type RoomState = {
  hostWs: WsSocket | null;
  hostSecretHash: Buffer | null;
  ended: boolean;
  endedReason: string;
  pending: Map<string, PendingReq>;
  streams: Map<string, { controller: ReadableStreamDefaultController<Uint8Array>; closed: boolean }>;
};

export type LocalShareRelay = {
  url: string;
  port: number;
  stop: () => void;
};

export const startLocalShareRelay = (options?: {
  port?: number;
  assetsDir?: string;
  relayAccessToken?: string;
}): LocalShareRelay => {
  const rooms = new Map<string, RoomState>();
  const assetsDir = options?.assetsDir;

  const getRoom = (shareId: string): RoomState => {
    let room = rooms.get(shareId);
    if (!room) {
      room = {
        hostWs: null,
        hostSecretHash: null,
        ended: false,
        endedReason: 'This shared session has ended.',
        pending: new Map(),
        streams: new Map(),
      };
      rooms.set(shareId, room);
    }
    return room;
  };

  const sendToHost = (room: RoomState, frame: RelayToHostFrame): boolean => {
    if (!room.hostWs) return false;
    try {
      room.hostWs.send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  };

  const failPending = (room: RoomState, status: number, error: string, code: string) => {
    for (const [id, entry] of room.pending) {
      clearTimeout(entry.timer);
      room.pending.delete(id);
      if (entry.headSent && entry.controller) {
        try {
          entry.controller.error(new Error(error));
        } catch {
          // ignore
        }
      } else {
        entry.resolve(jsonRes(status, { error, code }));
      }
    }
  };

  const closeStreams = (room: RoomState, reason: string) => {
    for (const [id, stream] of room.streams) {
      room.streams.delete(id);
      if (stream.closed) continue;
      stream.closed = true;
      try {
        stream.controller.enqueue(encoder.encode(`event: end\ndata: ${JSON.stringify({ reason })}\n\n`));
        stream.controller.close();
      } catch {
        // ignore
      }
    }
  };

  const endRoom = (room: RoomState, reason: string) => {
    room.ended = true;
    room.endedReason = reason;
    const ws = room.hostWs;
    room.hostWs = null;
    if (ws) {
      try {
        ws.close(1000, reason);
      } catch {
        // ignore
      }
    }
    failPending(room, 410, reason, 'share-ended');
    closeStreams(room, 'share-ended');
  };

  const handleHostFrame = (room: RoomState, frame: HostToRelayFrame) => {
    if (frame.type === 'pong' || frame.type === 'host_ready') return;
    if (frame.type === 'host_ended') {
      endRoom(room, frame.reason || 'The host ended this shared session.');
      return;
    }
    if (frame.type === 'res_head') {
      const entry = room.pending.get(frame.reqId);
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
          room.pending.delete(frame.reqId);
        },
      });
      entry.resolve(new Response(stream, { status: frame.status, headers }));
      return;
    }
    if (frame.type === 'res_chunk') {
      const entry = room.pending.get(frame.reqId);
      if (!entry || !entry.headSent || !entry.controller) return;
      if (frame.seq !== entry.expectedSeq) {
        clearTimeout(entry.timer);
        room.pending.delete(frame.reqId);
        try {
          entry.controller.error(new Error('Out-of-order response chunk'));
        } catch {
          // ignore
        }
        return;
      }
      entry.expectedSeq += 1;
      entry.controller.enqueue(new Uint8Array(Buffer.from(frame.data, 'base64url')));
      return;
    }
    if (frame.type === 'res_end') {
      const entry = room.pending.get(frame.reqId);
      if (!entry) return;
      clearTimeout(entry.timer);
      room.pending.delete(frame.reqId);
      if (entry.headSent && entry.controller) {
        try {
          entry.controller.close();
        } catch {
          // ignore
        }
      } else {
        entry.resolve(jsonRes(502, { error: 'Host sent an incomplete response.' }));
      }
      return;
    }
    if (frame.type === 'sse_event') {
      const stream = room.streams.get(frame.streamId);
      if (!stream || stream.closed) return;
      try {
        stream.controller.enqueue(encoder.encode(`data: ${frame.data}\n\n`));
      } catch {
        stream.closed = true;
        room.streams.delete(frame.streamId);
      }
      return;
    }
    if (frame.type === 'sse_end') {
      const stream = room.streams.get(frame.streamId);
      if (!stream || stream.closed) return;
      stream.closed = true;
      room.streams.delete(frame.streamId);
      try {
        if (frame.reason) {
          stream.controller.enqueue(encoder.encode(`event: end\ndata: ${JSON.stringify({ reason: frame.reason })}\n\n`));
        }
        stream.controller.close();
      } catch {
        // ignore
      }
    }
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Bun runtime global in tests/dev
  const bun = (globalThis as any).Bun as {
    serve: (config: Record<string, unknown>) => { port: number; stop: (closeActive?: boolean) => void };
  };

  const server = bun.serve({
    hostname: '127.0.0.1',
    port: options?.port ?? 0,
    fetch: async (request: Request, srv: { upgrade: (req: Request, opts: { data: WsSocket['data'] }) => boolean }) => {
      const url = new URL(request.url);
      if (url.pathname === '/health') return jsonRes(200, { ok: true, service: 'ember-share-relay', version: 1 });

      const hostMatch = /^\/host\/([^/]+)$/.exec(url.pathname);
      if (hostMatch) {
        const shareId = hostMatch[1]!;
        if (!SHARE_ID_RE.test(shareId)) return jsonRes(400, { error: 'Invalid share identifier' });
        if (options?.relayAccessToken && request.headers.get('x-ember-relay-token') !== options.relayAccessToken) {
          return jsonRes(403, { error: 'Relay access token required' });
        }
        const auth = request.headers.get('authorization') ?? '';
        const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
        if (bearer.length < 32 || bearer.length > 256) return jsonRes(401, { error: 'Missing host credentials' });
        const room = getRoom(shareId);
        if (room.ended) return jsonRes(410, { error: 'Share room ended' });
        const secretHash = sha256Buf(bearer);
        if (room.hostSecretHash && !timingSafeEqual(room.hostSecretHash, secretHash)) {
          return jsonRes(403, { error: 'Host credentials do not match this room' });
        }
        const ok = srv.upgrade(request, { data: { shareId, secretHash } });
        return ok ? undefined : jsonRes(426, { error: 'WebSocket upgrade required' });
      }

      const pageMatch = /^\/s\/([^/]+)\/?$/.exec(url.pathname);
      if (pageMatch && (request.method === 'GET' || request.method === 'HEAD')) {
        if (assetsDir) {
          const htmlPath = path.join(assetsDir, 'guest.html');
          if (fs.existsSync(htmlPath)) {
            return new Response(fs.readFileSync(htmlPath), {
              status: 200,
              headers: { 'Content-Type': 'text/html; charset=utf-8', ...SECURITY_HEADERS },
            });
          }
        }
        return new Response('<!doctype html><html><body>Ember Guest</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8', ...SECURITY_HEADERS },
        });
      }

      const apiMatch = /^\/s\/([^/]+)(\/(?:join|leave|api(?:\/.*)?))$/.exec(url.pathname);
      if (apiMatch) {
        const shareId = apiMatch[1]!;
        const subpath = apiMatch[2]!;
        if (!SHARE_ID_RE.test(shareId)) return jsonRes(400, { error: 'Invalid share identifier' });
        const secFetchSite = request.headers.get('sec-fetch-site');
        const origin = request.headers.get('origin');
        if (secFetchSite === 'cross-site' || (origin && origin !== url.origin)) {
          return jsonRes(403, { error: 'Cross-site requests are not allowed for shared sessions.' });
        }
        const room = rooms.get(shareId);
        if (!room) return jsonRes(503, { error: 'The host is offline.', code: 'host-offline' });
        if (room.ended) return jsonRes(410, { error: room.endedReason, code: 'share-ended' });
        if (!room.hostWs) return jsonRes(503, { error: 'The host is offline.', code: 'host-offline' });

        const cookie = parseGuestCookie(request.headers.get('cookie'), shareId, url.protocol === 'https:');
        const clientIp = request.headers.get('cf-connecting-ip') ?? '127.0.0.1';

        if (subpath === '/api/events' && request.method === 'GET') {
          if (room.streams.size >= MAX_CONCURRENT_SSE) {
            return jsonRes(429, { error: 'Too many active viewers on this shared session.' });
          }
          const streamId = randomUUID();
          const stream = new ReadableStream<Uint8Array>({
            start: (controller) => {
              room.streams.set(streamId, { controller, closed: false });
              controller.enqueue(encoder.encode(':connected\n\n'));
              sendToHost(room, { type: 'sse_open', streamId, ...(cookie ? { cookie } : {}), clientIp });
            },
            cancel: () => {
              const entry = room.streams.get(streamId);
              if (entry) entry.closed = true;
              room.streams.delete(streamId);
              sendToHost(room, { type: 'sse_close', streamId });
            },
          });
          return new Response(stream, {
            status: 200,
            headers: {
              'Content-Type': 'text/event-stream; charset=utf-8',
              'Cache-Control': 'no-store, no-transform',
              ...SECURITY_HEADERS,
            },
          });
        }

        let bodyText: string | undefined;
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          const buf = new Uint8Array(await request.arrayBuffer());
          if (buf.byteLength > MAX_GUEST_REQUEST_BYTES) return jsonRes(413, { error: 'Request body is too large.' });
          bodyText = new TextDecoder().decode(buf);
        }

        const reqId = randomUUID();
        return new Promise<Response>((resolve) => {
          const timer = setTimeout(() => {
            const entry = room.pending.get(reqId);
            if (!entry) return;
            room.pending.delete(reqId);
            resolve(jsonRes(504, { error: 'The host did not answer in time.', code: 'host-timeout' }));
          }, REQUEST_TIMEOUT_MS);
          room.pending.set(reqId, { resolve, headSent: false, expectedSeq: 0, timer });
          const sent = sendToHost(room, {
            type: 'req',
            reqId,
            method: request.method,
            subpath: `${subpath}${url.search}`,
            ...(cookie ? { cookie } : {}),
            clientIp,
            ...(bodyText !== undefined ? { body: bodyText } : {}),
          });
          if (!sent) {
            clearTimeout(timer);
            room.pending.delete(reqId);
            resolve(jsonRes(503, { error: 'The host is offline.', code: 'host-offline' }));
          }
        });
      }

      if (assetsDir && (request.method === 'GET' || request.method === 'HEAD')) {
        const candidate = path.resolve(assetsDir, url.pathname.replace(/^\/+/, ''));
        if (candidate.startsWith(`${path.resolve(assetsDir)}${path.sep}`) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          const ext = path.extname(candidate);
          const type =
            ext === '.js' ? 'text/javascript; charset=utf-8'
            : ext === '.css' ? 'text/css; charset=utf-8'
            : ext === '.svg' ? 'image/svg+xml'
            : ext === '.png' ? 'image/png'
            : 'application/octet-stream';
          return new Response(fs.readFileSync(candidate), { status: 200, headers: { 'Content-Type': type, ...SECURITY_HEADERS } });
        }
      }

      return jsonRes(404, { error: 'Not found' });
    },
    websocket: {
      open(ws: WsSocket) {
        const room = getRoom(ws.data.shareId);
        room.hostSecretHash = ws.data.secretHash;
        const prev = room.hostWs;
        room.hostWs = ws;
        if (prev && prev !== ws) {
          try {
            prev.close(1000, 'Replaced');
          } catch {
            // ignore
          }
        }
        sendToHost(room, { type: 'ping', at: Date.now() });
      },
      message(ws: WsSocket, raw: string | Buffer) {
        const room = rooms.get(ws.data.shareId);
        if (!room || room.hostWs !== ws) return;
        const text = typeof raw === 'string' ? raw : raw.toString('utf8');
        try {
          handleHostFrame(room, JSON.parse(text) as HostToRelayFrame);
        } catch {
          // ignore malformed frames
        }
      },
      close(ws: WsSocket) {
        const room = rooms.get(ws.data.shareId);
        if (!room || room.hostWs !== ws) return;
        room.hostWs = null;
        failPending(room, 503, 'The host disconnected.', 'host-offline');
        closeStreams(room, 'host-offline');
      },
    },
  });

  return {
    url: `http://127.0.0.1:${server.port}`,
    port: server.port,
    stop: () => {
      for (const room of rooms.values()) {
        failPending(room, 503, 'Relay stopped', 'host-offline');
        closeStreams(room, 'host-offline');
      }
      server.stop(true);
    },
  };
};
