import { WebSocket } from 'undici';
import {
  splitIntoRelayChunks,
  type HostToRelayFrame,
  type RelayToHostFrame,
} from './shareCrypto';

export type RelayConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'ended';

export type RelayReqFrame = Extract<RelayToHostFrame, { type: 'req' }>;
export type RelaySseOpenFrame = Extract<RelayToHostFrame, { type: 'sse_open' }>;

export type HostResponsePayload = {
  status: number;
  contentType?: string;
  setCookie?: string;
  retryAfter?: string;
  body: Uint8Array;
};

export type HostSseStream = {
  /** Send a JSON-serialized EncryptedEnvelope; the relay wraps it as `data: <json>\n\n`. */
  send: (envelopeJson: string) => boolean;
  close: (reason?: string) => void;
};

export type ShareRelaySocket = {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
};

export type ShareRelaySocketFactory = (url: string, headers: Record<string, string>) => ShareRelaySocket;

export type ShareRelayClientOptions = {
  relayBaseUrl: string;
  shareId: string;
  hostSecret: string;
  relayAccessToken?: string;
  onRequest: (frame: RelayReqFrame) => Promise<HostResponsePayload>;
  onSseOpen: (frame: RelaySseOpenFrame, stream: HostSseStream) => Promise<void> | void;
  onSseClose: (streamId: string) => void;
  onStatusChange?: (status: RelayConnectionStatus) => void;
  createSocket?: ShareRelaySocketFactory;
};

const RECONNECT_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000];
const WS_OPEN = 1;

export const relayWebSocketUrl = (relayBaseUrl: string, shareId: string): string => {
  const base = relayBaseUrl.replace(/\/+$/, '');
  const wsBase = base.replace(/^http:\/\//i, 'ws://').replace(/^https:\/\//i, 'wss://');
  return `${wsBase}/host/${encodeURIComponent(shareId)}`;
};

const defaultCreateSocket: ShareRelaySocketFactory = (url, headers) =>
  new WebSocket(url, { headers }) as unknown as ShareRelaySocket;

/**
 * Outbound WebSocket client connecting Ember desktop to a Cloudflare ShareRoom Durable Object
 * (or local dev relay). Multiplexes encrypted guest HTTP requests and SSE streams while the share
 * stays active, and notifies the relay on explicit stop or quit.
 */
export class ShareRelayClient {
  private readonly opts: ShareRelayClientOptions;
  private readonly createSocket: ShareRelaySocketFactory;
  private socket: ShareRelaySocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private stopped = false;
  private status: RelayConnectionStatus = 'connecting';
  private readonly openStreams = new Set<string>();

  constructor(opts: ShareRelayClientOptions) {
    this.opts = opts;
    this.createSocket = opts.createSocket ?? defaultCreateSocket;
  }

  getStatus(): RelayConnectionStatus {
    return this.status;
  }

  start(): void {
    if (this.stopped) return;
    this.connect();
  }

  reconnectNow(): void {
    if (this.stopped) return;
    this.clearReconnectTimer();
    this.reconnectAttempt = 0;
    if (this.socket) {
      const old = this.socket;
      this.socket = null;
      try {
        old.close(1000, 'reconnecting');
      } catch {
        // ignore
      }
    }
    this.connect();
  }

  stop(reason = 'The session owner ended sharing.'): void {
    if (this.stopped) return;
    this.stopped = true;
    this.clearReconnectTimer();
    this.openStreams.clear();
    if (this.socket) {
      const sock = this.socket;
      this.socket = null;
      if (sock.readyState === WS_OPEN) {
        this.sendFrame(sock, { type: 'host_ended', reason });
      }
      try {
        sock.close(1000, 'share ended');
      } catch {
        // ignore
      }
    }
    this.setStatus('ended');
  }

  private setStatus(next: RelayConnectionStatus): void {
    if (this.status === next) return;
    this.status = next;
    this.opts.onStatusChange?.(next);
  }

  private clearReconnectTimer(): void {
    if (!this.reconnectTimer) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private sendFrame(socket: ShareRelaySocket | null, frame: HostToRelayFrame): boolean {
    if (!socket || socket.readyState !== WS_OPEN) return false;
    try {
      socket.send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  }

  private connect(): void {
    if (this.stopped) return;
    this.setStatus(this.reconnectAttempt === 0 ? 'connecting' : 'reconnecting');
    const url = relayWebSocketUrl(this.opts.relayBaseUrl, this.opts.shareId);
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.opts.hostSecret}`,
      ...(this.opts.relayAccessToken ? { 'X-Ember-Relay-Token': this.opts.relayAccessToken } : {}),
    };

    let socket: ShareRelaySocket;
    try {
      socket = this.createSocket(url, headers);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;

    socket.onopen = () => {
      if (this.socket !== socket || this.stopped) {
        try {
          socket.close();
        } catch {
          // ignore
        }
        return;
      }
      this.reconnectAttempt = 0;
      this.sendFrame(socket, { type: 'host_ready', shareId: this.opts.shareId });
      this.setStatus('connected');
    };

    socket.onmessage = (event) => {
      if (this.socket !== socket || this.stopped) return;
      if (typeof event.data !== 'string') return;
      let frame: RelayToHostFrame;
      try {
        frame = JSON.parse(event.data) as RelayToHostFrame;
      } catch {
        return;
      }
      this.handleFrame(socket, frame);
    };

    socket.onerror = () => {
      // onclose handles reconnect
    };

    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      const closedStreams = [...this.openStreams];
      this.openStreams.clear();
      for (const streamId of closedStreams) {
        this.opts.onSseClose(streamId);
      }
      if (!this.stopped) {
        this.scheduleReconnect();
      }
    };
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    this.clearReconnectTimer();
    this.setStatus('reconnecting');
    const delay = RECONNECT_DELAYS_MS[Math.min(this.reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)]!;
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private handleFrame(socket: ShareRelaySocket, frame: RelayToHostFrame): void {
    if (frame.type === 'ping') {
      this.sendFrame(socket, { type: 'pong', at: frame.at });
      return;
    }
    if (frame.type === 'req') {
      void this.handleRequest(socket, frame);
      return;
    }
    if (frame.type === 'sse_open') {
      this.handleSseOpen(socket, frame);
      return;
    }
    if (frame.type === 'sse_close') {
      this.openStreams.delete(frame.streamId);
      this.opts.onSseClose(frame.streamId);
    }
  }

  private async handleRequest(socket: ShareRelaySocket, frame: RelayReqFrame): Promise<void> {
    let result: HostResponsePayload;
    try {
      result = await this.opts.onRequest(frame);
    } catch {
      result = {
        status: 500,
        contentType: 'application/json; charset=utf-8',
        body: new TextEncoder().encode(
          JSON.stringify({ error: 'Ember could not handle this request right now. Try again in a moment.' })
        ),
      };
    }

    const headOk = this.sendFrame(socket, {
      type: 'res_head',
      reqId: frame.reqId,
      status: result.status,
      contentType: result.contentType ?? 'application/json; charset=utf-8',
      ...(result.setCookie ? { setCookie: result.setCookie } : {}),
      ...(result.retryAfter ? { retryAfter: result.retryAfter } : {}),
    });
    if (!headOk) return;

    const chunks = splitIntoRelayChunks(result.body);
    for (let index = 0; index < chunks.length; index += 1) {
      const ok = this.sendFrame(socket, {
        type: 'res_chunk',
        reqId: frame.reqId,
        seq: index,
        data: chunks[index]!,
      });
      if (!ok) return;
    }
    this.sendFrame(socket, { type: 'res_end', reqId: frame.reqId });
  }

  private handleSseOpen(socket: ShareRelaySocket, frame: RelaySseOpenFrame): void {
    const streamId = frame.streamId;
    this.openStreams.add(streamId);
    let closed = false;

    const stream: HostSseStream = {
      send: (envelopeJson: string): boolean => {
        if (closed || this.socket !== socket) return false;
        return this.sendFrame(socket, {
          type: 'sse_event',
          streamId,
          data: envelopeJson,
        });
      },
      close: (reason?: string): void => {
        if (closed) return;
        closed = true;
        this.openStreams.delete(streamId);
        this.sendFrame(socket, {
          type: 'sse_end',
          streamId,
          ...(reason ? { reason } : {}),
        });
      },
    };

    void Promise.resolve(this.opts.onSseOpen(frame, stream)).catch(() => {
      stream.close('Stream could not be initialized.');
    });
  }
}
