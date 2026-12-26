# Share a chat with a guest

This source feature needs an updated Ember desktop, an updated Kiln and a deployed share relay.
It is separate from private browser access and **Share this Kiln**. Never send someone your
remote password, provider key or Kiln token to invite them.

1. Open a Kiln chat in the desktop app. Choose **Share**, then **Create link**.
2. Copy the link and send it privately to one trusted person. Have them open it in a browser,
   enter a name and choose **Join**. They need no account, VPN or app.
3. Ask them for the six digits shown in their tab over a channel where you know who they are.
   The name alone proves nothing. Check the code in **Guest waiting** before admitting them.
   If it doesn't match, stop sharing and make a new link. The chat must be idle to admit a guest.
4. Your guest can send up to 30 text prompts during the hour starting when you create the link.
   Each prompt uses your provider account. One follow-up can wait behind a busy turn.
   Keep Kiln online. A standalone Kiln can keep sharing after you quit Ember, but the included
   Kiln stops when you quit. You need Ember to approve tools.
5. Choose **Stop sharing** to disconnect the guest. Closing or reloading their tab or losing the
   connection also ends the invitation. Make a fresh link to rejoin. Check the transcript before
   resending an uncertain message. Stopping sharing does not cancel work Kiln already accepted.
   Review queued messages and use the chat's Stop control separately as needed.

## What your guest can learn

The browser receives new human and assistant text, including live answer text, and general work
status. Kiln does not send earlier entries, reasoning blocks, tool records, images or other chats.
**The bot still knows the conversation.** It can repeat private instructions, old messages or
material it has read in its answers. Use a fresh chat without sensitive context if in doubt.
Guest prompts stay in your transcript, prefixed with their chosen name. Treat those prompts as
untrusted even after you stop sharing.

Joining switches off YOLO. Kiln requires individual approval for file and shell tools and blocks
other tools, including delegation, scheduling and MCP. A shell command you allow can still access
your machine. This is not a sandbox. Decline anything you would not run yourself. After a
disconnect or restart, restrictions remain in place so unfinished work cannot inherit automatic
permissions. Once the chat and queue are idle, review the conversation, then choose **Restricted**
and **Lift restrictions and resume saved rules**. YOLO stays off until you enable it separately.

## Operate the relay

The Worker in `share/` serves the browser client and pairs two outbound WebSockets in a Durable
Object. No inbound port, public Kiln listener or Tailscale configuration change is needed.
The invite fragment contains a random room identifier and encryption key. The browser removes
the fragment on load. Host and browser encrypt messages with AES-GCM, authenticating direction
and sequence. The relay stores pairing state until expiry, not chat contents. It sees connection
metadata, room IDs, timing and traffic sizes. You must trust whoever serves the browser JavaScript
and anyone who handles the complete link. Do not add analytics or third-party scripts.

Run `wrangler deploy --dry-run` from `share/` to check the bindings. For a public rollout, review
the Cloudflare account, rate limits and costs first. Deploy the Worker with its assets and SQLite
Durable Object migration, then attach `share.getemberbots.com` as a custom domain. Alternatively,
set `EMBER_SHARE_ORIGIN` in Kiln's environment to a trusted dedicated HTTPS origin without a path
or trailing slash. Do not point it at the desktop browser server. Creating a link connects to the
relay; opening the dialog only checks Kiln.

For local verification, run `wrangler dev --local --port 8796` in `share/`. In another terminal
at the repository root, run:

```sh
EMBER_SHARE_ORIGIN=http://127.0.0.1:8796 bun test ./packages/kiln/test/sessionShare.test.ts
```

This uses a temporary Kiln database, a faux provider and a mobile-sized Chromium browser.
After deployment, verify a disposable chat from a phone on cellular with the VPN off. Check
approval, delivery in both directions, link reuse, expiry, disconnection and ending a share while
a tool waits. Never use a production chat for the smoke test.
