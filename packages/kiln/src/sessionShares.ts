import { randomBytes } from "node:crypto";
import type { Context } from "@earendil-works/chord/context";
import { InboxDoc, LiveDoc, type ConversationId, type EntryId, type Harness } from "@earendil-works/pi-durable";
import { channel } from "../../../share/public/channel.mjs";
import { Approvals, ApprovalsDoc, AutoAcceptDoc } from "./approvals";
import { MetaDoc } from "./meta";
import { StopQueueDoc } from "./stopQueueHandoff";
import { badRequest, idOf, json, readBody } from "./server/http";

type Room = {
  socket: WebSocket;
  room: string;
  link: string;
  expires: number;
  name?: string;
  code?: string;
  approved: boolean;
  timer?: ReturnType<typeof setTimeout>;
  send: (value: object) => void;
};

export function sessionShares(harness: Harness, context: Context) {
  const rooms = new Map<ConversationId, Room>();
  const origin = process.env.EMBER_SHARE_ORIGIN ?? "https://share.getemberbots.com";
  const stop = (id: ConversationId, room: Room) => {
    if (rooms.get(id) !== room) return;
    rooms.delete(id);
    clearTimeout(room.timer);
    room.socket.close();
  };
  const active = (id: ConversationId, room: Room) =>
    rooms.get(id) === room && room.socket.readyState === 1 && Date.now() < room.expires;

  async function handle(request: Request, path: string) {
    const id = idOf<ConversationId>(path.slice("/session-shares/".length));
    if (!id) return badRequest("Select an existing chat to share.");
    const conversation = await harness.conversation(id, context);
    if (!conversation) return badRequest("Kiln cannot find this chat. Refresh your sessions.");
    const body = request.method === "POST" ? await readBody(request) : {};
    const current = rooms.get(id);
    const conflict = () => json({ error: "Sharing changed. Refresh before trying again." }, 409);
    if (request.method === "GET") {
      const meta = await harness.snapshot(MetaDoc, id, context);
      return json({
        restricted: !!meta?.guestRestricted,
        ...(current && {
          room: current.room, expires: current.expires, name: current.name, code: current.code, approved: current.approved,
          link: !current.name && active(id, current) ? current.link : undefined,
        }),
      });
    }
    if (request.method !== "POST") return badRequest("Use the sharing controls in Ember.");
    if (body.action === "release" && !current) {
      const released = await harness.commit(async tx => {
        const meta = await tx.doc(MetaDoc, id);
        if ((await tx.doc(LiveDoc, id)).run || (await tx.doc(InboxDoc, id)).items.length ||
          (await tx.doc(StopQueueDoc, id)).pending || rooms.has(id)) return false;
        delete meta.guestRestricted;
        return true;
      }, context);
      return released ? json({}) : conflict();
    }
    if (current && body.room === current.room && body.action === "stop") {
      stop(id, current);
      return json({});
    }
    if (current?.name && body.room === current.room && body.action === "approve" && !current.approved && body.code === current.code) {
      const agent = await conversation.agent(context);
      if (!agent.extensions.some(extension => extension.name === Approvals.name)) {
        return badRequest("Kiln needs tool approvals enabled. Choose another chat.");
      }
      const latest = await conversation.entries({}, 1, undefined, context);
      let cursor = Number(latest.items[0]?.id ?? 0);
      const admitted = await harness.commit(async tx => {
        const meta = await tx.doc(MetaDoc, id);
        const auto = await tx.doc(AutoAcceptDoc, id);
        if (meta.archived || meta.kind === "worker" || (await tx.doc(LiveDoc, id)).run ||
          (await tx.doc(InboxDoc, id)).items.length || (await tx.doc(StopQueueDoc, id)).pending ||
          !active(id, current) || current.approved) return false;
        meta.guestRestricted = true;
        auto.enabled = false;
        return true;
      }, context);
      if (!admitted || !active(id, current)) return conflict();
      current.approved = true;
      current.send({ joined: true });
      clearTimeout(current.timer);
      let lastStatus = "";
      let lastPreview = "";
      const refresh = async () => {
        if (!active(id, current)) return stop(id, current);
        const meta = await harness.snapshot(MetaDoc, id, context);
        if (!meta?.guestRestricted || meta.archived) return stop(id, current);
        // Only project new human and bot prose. Never forward raw views, documents or tool data.
        const page = await conversation.entries({ minEntryId: (cursor + 1) as EntryId }, 32, undefined, context);
        if (page.next) return stop(id, current);
        for (const entry of [...page.items].reverse()) {
          cursor = Number(entry.id);
          const user = entry.kind === "pi.user";
          if (!user && entry.kind !== "pi.assistant") continue;
          const message = entry.model?.[0];
          if (!message || message.role !== (user ? "user" : "assistant")) continue;
          const content = message.content;
          const text = typeof content === "string" ? content :
            content.filter(part => part.type === "text").map(part => part.text).join("\n");
          if (text && active(id, current)) current.send({ user, text: text.slice(0, 40000) });
        }
        const live = await harness.snapshot(LiveDoc, id, context);
        const approvals = live?.run && await harness.snapshot(ApprovalsDoc, id, context);
        const status = !live?.run ? live?.runFailure ? "The bot stopped. Ask the host to check the chat." : "Connected"
          : Object.values(approvals?.items ?? {}).some(item => item.status === "pending")
          ? "Waiting for the host to approve a tool." : "Working...";
        if (!active(id, current)) return stop(id, current);
        const preview = live?.generation?.message?.content
          ?.filter(part => part.type === "text").map(part => part.text).join("\n").slice(0, 40000) ?? "";
        if (preview !== lastPreview) current.send({ preview });
        lastPreview = preview;
        if (status !== lastStatus) current.send({ status });
        lastStatus = status;
        current.timer = setTimeout(() => void refresh().catch(() => stop(id, current)), 900);
      };
      void refresh().catch(() => stop(id, current));
      return json({});
    }
    if (body.action !== "create" || current) return conflict();
    if (!/^https:\/\/[a-z0-9.-]+$|^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) return badRequest("Check the share server address.");
    const room = randomBytes(24).toString("hex");
    const secret = randomBytes(32).toString("hex");
    const socket = new WebSocket(`${origin.replace(/^http/, "ws")}/host/${room}`);
    let count = 0;
    let next = 0;
    const share: Room = {
      socket, room, link: `${origin}/#${room}.${secret}`, expires: Date.now() + 3600000, approved: false,
      send: channel(socket, secret, true, async packet => {
        if (!active(id, share)) return;
        if (!share.name && typeof packet.code === "string" && /^\d{6}$/.test(packet.code) &&
          typeof packet.name === "string" && /^[\p{L}\p{N} .'-]{1,32}$/u.test(packet.name) && packet.name.trim()) {
          share.name = packet.name.trim();
          share.code = packet.code;
          return;
        }
        if (!share.approved || typeof packet.text !== "string" || !packet.text.trim() ||
          packet.text.length > 4000) return stop(id, share);
        if (count >= 30 || Date.now() < next) {
          share.send({ receipt: "paused", status: count >= 30 ? "Ask the host for a new link to send more messages." : "Wait a second and try again." });
          return;
        }
        next = Date.now() + 1000;
        const content = `[Guest: ${share.name}] ${packet.text}`;
        const accepted = await harness.commit(async tx => {
          const meta = await tx.doc(MetaDoc, id);
          if (!meta.guestRestricted || meta.archived || (await tx.doc(InboxDoc, id)).items.length ||
            (await tx.doc(StopQueueDoc, id)).pending || !active(id, share)) return false;
          await conversation.admit(tx, { type: "input", content, whenBusy: "followUp" });
          return true;
        }, context);
        if (accepted) count++;
        share.send(accepted ? { receipt: "accepted", status: `Kiln received your message. ${30 - count} left.` }
          : { receipt: "busy", status: "A message is waiting. Try again after the bot replies." });
      }),
    };
    rooms.set(id, share);
    socket.onclose = socket.onerror = () => stop(id, share);
    share.timer = setTimeout(() => stop(id, share), 10000);
    socket.onopen = () => {
      if (!active(id, share)) return stop(id, share);
      clearTimeout(share.timer);
      share.timer = setTimeout(() => stop(id, share), share.expires - Date.now());
    };
    return json({ room });
  }
  return { handle, close: () => rooms.forEach((room, id) => stop(id, room)) };
}
