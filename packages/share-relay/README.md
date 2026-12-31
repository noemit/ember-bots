# Ember Share Relay (`packages/share-relay`)

Stateless, end-to-end encrypted WebSocket relay for Ember remote session sharing on Cloudflare Workers + Durable Objects.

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

## Abuse limits

The Worker refuses oversized guest bodies *before* buffering them: a truthful `Content-Length`
over 64 KiB is rejected unread, and the body stream itself is counted, so a missing or lying
header cannot make the relay hold more than the cap in memory either. Every guest request (join,
leave, API, stream open) also passes a per-IP token bucket inside the room — 120 burst, 4/s
sustained — and one network can hold at most 4 of a room's 10 viewer streams. Rooms still cap at
200 MiB total traffic and 24 hours.

These in-worker limits protect individual rooms and the host behind them. They cannot stop an
attacker who rotates source addresses or invents fresh room ids, so on top of them configure
**zone-level rate limiting** in the Cloudflare dashboard (Security → Rate limiting rules) for the
`share.getemberbots.com` hostname, for example:

- `/s/*` paths: 100 requests per 10 seconds per IP, block 60 seconds.
- `/host/*` paths: 20 requests per minute per IP (hosts reconnect; they never need bursts).

Both rules only need to count and throttle — the Worker already returns correct 429 semantics for
legitimate clients.
