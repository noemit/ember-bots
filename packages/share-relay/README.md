# Ember Share Relay (`packages/share-relay`)

Stateless, end-to-end encrypted WebSocket relay for Ember Bots remote session sharing on Cloudflare Workers + Durable Objects.

- **Zero secrets in git:** `wrangler.toml` contains only public bindings. Copy `wrangler.local.toml.example` to `wrangler.local.toml` (gitignored) to attach your custom domain (e.g. `share.getemberbots.com`).
- **Zero-knowledge routing:** All guest prompts, transcripts, tool runs, and screenshots are encrypted end-to-end with AES-256-GCM using the `#k=` URL fragment key that never leaves the host or guest browser.
- **Host-live lifecycle:** Each share room lives in memory only while the host's outbound WebSocket is connected. When the host disconnects or ends sharing, guests immediately see an offline or ended screen.

## Deploy

1. Build the Guest UI bundle into `packages/share-relay/public`:
   ```sh
   bun run build:guest
   ```
2. Copy `wrangler.local.toml.example` to `wrangler.local.toml` and set your `routes` / `account_id` if needed.
3. Deploy using your logged-in `wrangler`:
   ```sh
   wrangler deploy --config packages/share-relay/wrangler.local.toml
   ```
4. Optional: restrict who can open host rooms by setting a Cloudflare Worker secret (never committed):
   ```sh
   wrangler secret put RELAY_ACCESS_TOKEN --config packages/share-relay/wrangler.local.toml
   ```
