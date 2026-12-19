# Ember Bots

**A bot workspace designed for high performing humans. Built on pi-durable to help you think, steer and stay organized.**

Ember is a bot workspace with support for multiple model providers. Visual mnemonics
and familiar patterns help you manage cognitive load while directing several bots. It works
out of the box on your own machine, and can connect to a second computer or container that serves
as an always-on bot hub. Bring those workspaces together in Ember on your primary device, or
access your running desktop workspace from a phone or tablet over a private network like Tailscale.

[Download](#downloads--quick-install) · [First use](#first-use) · [Providers](#model-providers) · [Tailscale](docs/tailscale.md) · [Build from source](#run-from-source) · [Contribute](docs/development.md#contributing)

![Ember showing a quoted finding, a draft comment on that finding, background threads, and a human direction ready in the composer.](docs/images/workspace.png)

*Current development UI, running locally with sample conversations. The comment and message are
unsent: the person decides when to send them. Published releases may show an earlier interface.*

## Downloads & quick install

Get the desktop app from [GitHub Releases](https://github.com/noemit/ember-bots/releases/latest).
Check the release notes there for the included Kiln version. [Build from source](#run-from-source)
to try changes that have not shipped yet.

| Platform | Download |
| --- | --- |
| macOS, Apple Silicon | [Ember DMG](https://github.com/noemit/ember-bots/releases/latest/download/Ember-macos-arm64.dmg) — open it and move Ember to Applications; [ZIP](https://github.com/noemit/ember-bots/releases/latest/download/Ember-macos-arm64.zip) also available |
| Linux, x64 | [AppImage](https://github.com/noemit/ember-bots/releases/latest/download/Ember-linux-x64.AppImage) or [tar archive](https://github.com/noemit/ember-bots/releases/latest/download/Ember-linux-x64.tar.gz) |
| Windows, x64 | [Ember setup](https://github.com/noemit/ember-bots/releases/latest/download/Ember-windows-x64-setup.exe) — run the installer; [ZIP](https://github.com/noemit/ember-bots/releases/latest/download/Ember-windows-x64.zip) also available |

On Linux, give the downloaded AppImage execute permission in its file properties, then launch it.

**Windows signing warning:** Windows downloads are unsigned and use manual updates only. Microsoft Defender SmartScreen
may show “Windows protected your PC” or an unknown publisher. If you downloaded the installer from
the release page and trust this build, choose **More info → Run anyway** when offered.
Your organisation’s policy or Smart App Control may block installation without that option.
See [Microsoft’s explanation of signing and SmartScreen](https://learn.microsoft.com/windows/apps/package-and-deploy/smartscreen-reputation).

The desktop app includes **Kiln**, Ember’s bot harness. It starts when Ember starts; you do not
need to clone a repository, run a server, or paste a local connection token to get started.
Model access comes from the provider account you connect.

## First use

Already running bots elsewhere? In the new setup screen, choose
**[Connect to Ember on another computer or container](docs/usage.md#setting-up-another-computer)**.
No second provider key or workspace is needed. To run bots on this computer instead:

1. **Open Ember.** Its included Kiln appears as **This computer**.
2. **Connect a provider.** Follow setup to sign in to a supported provider or add an API key, then
   confirm the default model. You can change this later in **Settings → Providers**.
3. **Choose your workspace.** Pick the folder where your projects or work already live. Choose a
   project inside it, or work directly in that folder.
4. **Start a chat.** Choose **New bot**, confirm the project and model, and send a prompt. For
   example: “Inspect this project and propose a plan before making changes.”
5. **Review and steer.** Read the response, select a passage to comment on, or send your next
   direction. Comments stay in a draft until you send them.

Quitting Ember stops its included Kiln and active bot work; conversation history stays on disk.
On macOS, closing the window leaves the app running. For work that should continue after Ember
quits, use a [standalone Kiln](docs/instances.md#standalone-kiln-with-tinder).

## Model providers

Configure providers in **Settings → Providers** on the instance that will run your bots.
The table describes the current source; older downloads may expose fewer options.

| Provider | Connection available now |
| --- | --- |
| OpenAI | API key; ChatGPT account sign-in through the separate **OpenAI Codex** provider |
| Anthropic / Claude | API key; Claude subscription sign-in is not available yet |
| Google Gemini | API key |
| xAI / Grok | API key or account sign-in |
| DeepSeek, NVIDIA NIM, Fireworks | API key |
| OpenRouter | API key or account sign-in |
| DeepInfra | API key |
| OpenCode Zen, OpenCode Go | API key; models are discovered from the service |
| Vercel AI Gateway | Token Pass or AI Gateway API key |
| Kimi / Moonshot | Moonshot API key; Kimi Coding key or account sign-in |
| Meta | API key or account sign-in |
| GitHub Copilot | Existing token; interactive sign-in is not available yet |
| Ollama, LM Studio | Local runtime, detected when running with models loaded |

A provider being connected does not mean every model or feature is available. Your account,
the provider’s catalogue and the connected Kiln version determine the choices shown in Ember.

**Next support work:** complete Claude subscription sign-in and GitHub Copilot interactive
sign-in. These flows need additional prompts during authentication; they are not ready in Ember
and have no committed release date. Use the API-key or token route above in the meantime.

When you sign in to ChatGPT Plus/Pro through OpenAI Codex on a different computer, Ember
may ask for the address your browser lands on. Sign in, copy that
address from the browser's address bar even though the page fails to load, and paste it into the
dialog. That is what makes a sign-in work from a booth machine, a container, or a laptop driving a
Kiln somewhere else.

## Use Ember across your devices

Keep Ember running on your computer and open the same workspace from your phone, tablet or
another computer over Tailscale. Enable access, set a password, then open the private address.
Follow the [short Tailscale setup guide](docs/tailscale.md).

The [Android APK](docs/instances.md#android-apk) uses the desktop's remote access password, not a
standalone Kiln token. Starting with 1.29.0, you can enter the Tailscale HTTP address shown
in **Settings → Remote access** directly in the app. On 1.28.0, use private HTTPS in the app
or open the Tailscale HTTP address in your browser.

For bots that should keep working when you quit the desktop app, use a
[standalone Kiln on an always-on computer](docs/instances.md#standalone-kiln-with-tinder), then
connect it in **Settings → Computers and Containers**.

## What it does

- **Recognize a chat at a glance.** Each chat has a stable creature, colour and name. Blobs are
  mnemonic devices: they help you find the conversation you remember. Their movement shows work,
  thinking, questions and errors. Appearance and size are adjustable when you want more control.
- **Keep track of what you’ve read.** A read mark records your acknowledgement. Opening a chat does
  not mark its messages read. **New unread messages** finds unread replies; individual bubbles and
  **Mark all as read** let you clear them deliberately. Tool steps need no read receipt.
- **Give feedback on the exact passage.** Select part of a plan or response, add a comment, and
  collect several comments before sending them together. The bot gets the quoted text with
  your feedback.
- **Follow background work without repeated reports.** In the current source, new Kiln threads
  store their outcomes without copying routine reports into the main chat. A **Threads** tray
  shows progress and requests for your input. Source links in quoted findings open the worker’s
  conversation. **Ultra delegator** keeps substantial execution in background threads while
  leaving the foreground available for direction. This requires Kiln **1.9.0 or later**; existing
  workers retain their earlier delivery policy.
- **Reveal detail when you need it.** Tool output and thinking can stay folded. Queued messages,
  notes, threads and running processes live in trays above the composer. Drafts stay with their
  chats; optional split view shows conversations side by side.

## Using the workspace

![Ember with a leader chat whose worker is blocked on a question: the question is answered inline, the Threads tray shows 1 of 2 threads running, and the composer is ready for a direction.](docs/images/threads.png)

*A worker's question arrives in the leader's chat, labelled with the thread that asked it, so it can
be answered without opening that thread. The **Threads** tray reads running over total. Sample
conversations from the mock host; nothing here is sent anywhere.*

Other chats sit in the rail, with newer activity toward the bottom. The active chat’s creature
sits beside the composer. Select another chat to bring its identity into that corner; double-click
its name there to rename it. A chat you minimize stays available in the rail.

Use the composer to send, queue a follow-up, attach an image, or save a thought for later. Change
conversation text size in **Settings → Appearance**. Display controls let you reveal reasoning,
tools and message details as needed.

[Keyboard controls and local data](docs/usage.md) · [Connections and remote access](docs/instances.md)

## Run from source

You need **Node.js 22.12+**, **Bun 1.4.2** (pinned in [package.json](package.json)), and a graphical
desktop environment for Electron.

```sh
git clone https://github.com/noemit/ember-bots.git
cd ember-bots
bun install
bun install --cwd packages/kiln
bun run dev
```

This builds Kiln and the desktop app, then launches Ember with its own local Kiln. You should see
setup or your existing workspace. `dev` builds and launches; it is not a hot-reload command.

For an isolated development profile alongside your daily app:

```sh
EMBER_DATA_DIR=/tmp/ember-canary bun run dev
```

For a browser-only preview with synthetic sessions:

```sh
bun run dev:web
```

Open `http://localhost:5179`. This preview uses a mock bridge and does not connect to your real
instances. See [development and verification](docs/development.md) for checks, packaging and
architecture.

## Optional setups

<details>
<summary>Other computers, standalone Kiln, OpenChamber and browser access</summary>

Ember can connect to additional Kilns in **Settings → Computers and Containers**, and can discover HTTP endpoints
already configured in OpenChamber. Ember owns its included Kiln’s lifetime; connecting to another
Kiln does not give it ownership of that process.

- [Run Kiln independently with Tinder](docs/instances.md#standalone-kiln-with-tinder).
- [Connect another local or remote Kiln](docs/instances.md#connecting-another-kiln).
- [Connect OpenChamber](docs/instances.md#connecting-openchamber).
- [Use Ember from a browser over Tailscale](docs/instances.md#remote-access).

Available operations depend on the connected host and its version. Private Relay instances are
not currently supported.

</details>

## Development and verification

[Contributor guide](docs/development.md) · [Kiln wire contract](packages/kiln/README.md) · [Changelog](CHANGELOG.md)

The contributor guide covers local checks, browser and native testing, packaging, and how the
renderer, desktop process and harness fit together. Repository invariants live in [AGENTS.md](AGENTS.md).

## Troubleshooting

- **This computer is not answering:** open **Settings → Computers and Containers** to inspect the local Kiln’s
  status, then use **Instances → Reprobe instances** after it is available again.
- **Your model is unavailable:** use **Refresh models** or choose an available model in the picker.
  Your draft and explicit choice are kept until you decide what to use.
- **The browser shows sample chats:** `dev:web` is the UI preview. For your real chats, use the
  desktop app or enable its [remote access](docs/instances.md#remote-access).

## License

Ember’s software is licensed under [MIT](LICENSE), copyright Noemi Titarenco, with the
[brand and visual asset exception](#brand-and-visual-assets) below. The software source code,
including the renderer source, remains MIT-licensed. The vendored
[README Atlas skill](.agents/skills/readme-atlas/LICENSE) has its own MIT copyright notice.

## Brand and visual assets

Copyright © 2026 Noemi Titarenco. All rights reserved for the Ember branding and visual assets
described here.

The Ember name, logos, bot character artwork (“blobs”), and related Ember visual assets are
excluded from the repository’s MIT licence unless explicitly stated otherwise. This reservation
covers Ember branding and visual designs, including generated character artwork, not the software
source code that renders them. No trademark rights are granted.

This notice does not revoke permissions already granted for previously distributed copies.
Third-party names, marks and assets remain subject to their owners’ rights and applicable licences.

For permission to use Ember branding or visual assets, contact
[em-bot@mail.grokbot.com](mailto:em-bot@mail.grokbot.com).

Official website: [getemberbots.com](https://getemberbots.com).

> Documentation note: this README was drafted with AI assistance and has not yet been proofread
> by the maintainer.
