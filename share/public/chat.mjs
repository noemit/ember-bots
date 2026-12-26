import { channel } from "./channel.mjs";

const $ = selector => document.querySelector(selector);
const invite = /^#([0-9a-f]{48})\.([0-9a-f]{64})$/.exec(location.hash);
history.replaceState(null, "", "/");
const status = $("p"), join = $("#join"), chat = $("#chat"), draft = $("textarea");
const log = $("section"), send = $("#chat button");
let pending = false;
function end() {
  join.hidden = true;
  send.disabled = true;
  status.textContent = "Sharing ended. Ask the host for a new link." +
    (pending ? " Check whether your last message arrived before sending again." : "");
}
if (!invite) end();
join.onsubmit = event => {
  event.preventDefault();
  const name = $("input").value.trim();
  if (!name || !invite) return;
  if (!/^[\p{L}\p{N} .'-]{1,32}$/u.test(name)) {
    status.textContent = "Use letters, numbers, spaces, dots, apostrophes or hyphens for your name.";
    return;
  }
  join.hidden = true;
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");
  status.textContent = `Tell the host your code: ${code}. Keep this tab open while they let you in.`;
  const socket = new WebSocket(`${location.origin.replace(/^http/, "ws")}/guest/${invite[1]}`);
  socket.onclose = end;
  const preview = document.createElement("article");
  const post = channel(socket, invite[2], false, packet => {
    if (socket.readyState !== 1) return;
    if (packet.joined) {
      chat.hidden = false;
      draft.focus();
    }
    if (packet.status) status.textContent = packet.status;
    if (typeof packet.preview === "string") {
      preview.textContent = packet.preview;
      if (packet.preview) log.append(preview);
      else preview.remove();
    }
    if (packet.receipt) {
      if (packet.receipt === "accepted") draft.value = "";
      draft.readOnly = pending = send.disabled = false;
    }
    if (packet.text) {
      const row = document.createElement("article"), label = document.createElement("small");
      label.textContent = packet.user ? "Participant" : "Bot";
      if (packet.user) row.className = "user";
      row.append(label, packet.text);
      log.insertBefore(row, preview.parentNode ? preview : null);
      row.scrollIntoView({block:"nearest"});
    }
  });
  socket.onopen = () => post({name, code});
  chat.onsubmit = e => {
    e.preventDefault();
    if (pending || !draft.value.trim() || socket.readyState !== 1) return;
    draft.readOnly = pending = send.disabled = true;
    status.textContent = "Sending...";
    post({text:draft.value});
  };
  draft.onkeydown = e => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      chat.requestSubmit();
    }
  };
};
