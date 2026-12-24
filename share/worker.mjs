import { DurableObject } from "cloudflare:workers";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const match = /^\/(host|guest)\/([a-f0-9]{48})$/.exec(url.pathname);
    if (!match || request.headers.get("Upgrade")?.toLowerCase() !== "websocket")
      return new Response(null, { status: 404 });
    if (match[1] === "guest" && request.headers.get("Origin") !== url.origin)
      return new Response(null, { status: 403 });
    const { success } = await env.JOINS.limit({key: request.headers.get("CF-Connecting-IP") ?? "local"});
    if (!success) return new Response(null, { status: 429 });
    return env.ROOM.getByName(match[2]).fetch(request);
  },
};

// Each socket can pair only once. Never replace a disconnected guest under
// an existing approval, even if another browser has the original link.
export class Room extends DurableObject {
  async fetch(request) {
    const host = new URL(request.url).pathname.startsWith("/host/");
    const state = this.ctx.storage.kv.get("state");
    if (host ? state : state !== "waiting" || !this.ctx.getWebSockets("host").length)
      return new Response(null, { status: 409 });
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1], [host ? "host" : "guest"]);
    this.ctx.storage.kv.put("state", host ? "waiting" : "paired");
    if (host) await this.ctx.storage.setAlarm(Date.now() + 3600000);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  webSocketMessage(sender, data) {
    const guest = this.ctx.getTags(sender).includes("guest");
    if (typeof data === "string" || data.byteLength > (guest ? 20000 : 300000))
      return sender.close(1009);
    for (const peer of this.ctx.getWebSockets(guest ? "host" : "guest")) peer.send(data);
  }

  webSocketClose(sender) {
    for (const ws of this.ctx.getWebSockets()) if (ws !== sender) ws.close(1000);
  }

  webSocketError(sender) { this.webSocketClose(sender); }

  async alarm() {
    for (const ws of this.ctx.getWebSockets()) ws.close(1000);
    await this.ctx.storage.deleteAll();
  }
}
