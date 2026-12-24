# Using Ember

[Back to the README](../README.md)

## Setting up another computer

Choose **Connect to Ember on another computer or container** to use bots that already run
elsewhere. On the host, go to **Settings → Remote access → Share this Kiln** and copy its
URL and bearer token. For a container, use its Kiln URL and token. Keep the token private.
After connecting, Ember opens the most recent visible chat on that host, or a new draft if
there are no chats. The host keeps the conversations, models and files. You do not need a
second provider key, local model or workspace. Keep the host running while you use it.

Choose **Set Ember up on this computer** to run bots here instead. Connect a provider or
local model server, select a default model, then confirm the workspace for new chats.

## Chats and drafts

Choose a project or chat in the rail. The current bot stays in the list and appears in the chat
header. Enable Split view to show more than one conversation. Minimize closes a column without
hiding the chat. **Hide session** (the crossed-out eye) puts the chat away and offers **Undo**;
a working, queued or input-blocked chat asks for confirmation first. Ember does not send a stop
command, but hiding a leader also hides its workers and stops any working workers. Open
**Hidden sessions** in the rail to find it again; **Unhide session** (the eye) brings it back.

If you used manual groups in an earlier version, open those chats individually from the rail or
from their project cards. Their conversation histories stay with the chats.

Use the plus on a chat row to start a bot on the same computer in the same folder.
The new bot starts as a draft; nothing is created until you send.

Draft text and model choices persist across launches. Attachments and reply context stay in memory.
An unavailable model or reasoning level keeps your draft and choice visible: refresh the catalogue
or choose a replacement explicitly. **Server default** is an intentional selection.

### Finding a project

The project picker searches known projects across the selected Kiln, including locations outside
its workspace. **Frequent** ranks distinct chats started in the last 30 days; **Recent** ranks the
latest chat start, not the latest bot reply. Each list initially shows five projects and has its own
**Show more**. A project can appear in both. Opening folders, polling and worker activity do not
increase usage. The catalogue comes from loaded, visible human chats and configured projects—not a
scan of the computer. Scheduled runs do not count. Older hosts without start timestamps still supply
searchable locations, but not invented usage counts.

**Browse folders** opens a folder browser. Folder rows only open folders; **Choose this folder**
confirms the location. Use **Up one folder**, the breadcrumbs or **Computer** to reach sibling or
higher folders, and **Back to search** to return to your results. Path entry and **New folder** appear
only when requested. Creating a folder never overwrites one or creates missing parent folders.
Choosing a chat’s project does not change its host’s workspace or default project; those remain
separate, explicit settings.

Messages sent while a chat is busy can wait in the host’s follow-up queue. Alt/Option+Enter steers
the running turn instead. Notes stay parked until you send them or bring them back into the composer.
A chat’s running programs appear in its Processes tray and rail indicator.

Read marks belong to the human. Use New unread messages to navigate without acknowledging a reply;
click a reply or press its read bubble when you have read it. A brief background highlight and a
“Marked read” confirmation offer Undo without leaving the conversation. Selecting text or using a
link does not mark a reply read. With several unread replies, Mark all as read clears them together.
Tool steps do not need receipts. “↑ Jump to your last message” appears only when your last message
is above the view and none of your messages is visible; jumping never marks anything read.

Select a passage to open its floating annotation composer. Send follows the normal send/queue path;
Note saves it in For later. Both leave your main draft untouched. Clicking away or navigating with
an unfinished annotation asks **Save this annotation for later?** Save keeps a linked note; Discard
removes only the annotation. Escape returns to the editor. Failed saves keep your text visible and
retryable; there are no hidden, resumable annotation drafts. Quote links connect the saved annotation and its
source in both directions, without marking either read. Selections that cannot be mapped precisely
are refused rather than attached to the wrong passage. Internal thread-result retrieval does not
change your read marks.

## Helpers

The **Helpers** tab above the composer shows who is working on your bot’s behalf. Open a helper to
read its conversation, answer a question or review its evidence without leaving the main chat.

Right-click or long-press **Helpers** and choose **Show inactive helpers** to see completed
assignments and older, idle chats together. With the keyboard, focus **Helpers** and press **Shift+F10**.
**Completed** means the helper explicitly reported finishing, not that the lead bot verified the work.
Open the helper’s chat for the summary, evidence and remaining limitations. **Inactive** means an
older chat is quiet without a completion record. Ending a reply, going idle or retrieving a result
never completes a new task. A correction can reopen the same assignment; a different purpose belongs
in a new task. An answer to an older question does not silently reopen a completed assignment.

Task retrieval and navigation never acknowledge messages on your behalf.

New crews have one worker layer: the main chat is the root coordinator, and every worker sits
directly under it. If any worker needs a helper, that helper joins the same root as a sibling,
not a nested worker. New helpers requested from older nested crews also attach to the root. The requester keeps access to the
work it asked for; unrelated siblings do not gain access to each other. Spawn rate and budget
safeguards still apply, and no replacement or extra worker is started automatically.

## Questions

The **Questions** shelf collects decisions from the current chat and its workers, grouped by their
source. A question does not stop unrelated work. Work that depends on your decision must wait;
silence is never permission. Security approvals remain separate and still block the action.

Read the context, options and recommendation, then choose an option or write an answer and choose
**Send**. Each question accepts one immutable answer, then moves into **Answered and closed**.
There is no unsend, answer edit or repeated resume action. **Add more context** sends a separate
immutable message under the same question without replacing your answer or consuming the main
composer draft. An unconfirmed request retains its exact text and retry identity; a matching host
receipt can confirm delivery even if the original response was lost.

The shelf distinguishes an answer held on Kiln from one admitted or placed in its originating chat.
Neither admission nor placement proves that the bot has read or acted on it. The answer and added
context wait in order for the current turn and queued human directions rather than interrupting
them. **Go to question** uses a host-recorded message link; older records without one offer the
source chat, never a guessed message target.

A stopped, hidden, missing or reassigned origin cannot silently restart or receive permission for a
new assignment. Its answer stays held for explicit review, including when the task is Done or has
reported unfinished work. You may withdraw a question only before answering it; that closes the
request without undoing work already performed. Older blocking questions and OpenChamber forms
continue to appear in the conversation.

## Context and compaction

Ember offers a quiet **Compact** recommendation above the composer at approximately 100,000
current-context tokens, or 60% of the selected model’s context window if that is lower. The smaller-window
threshold leaves room for the next reply and tool output; it is conservative advice, not a guarantee
that a particular prompt fits. This measures the active context, not summed billed tokens or crew usage.
Hosts that do not report current context do not show the recommendation.

Compaction is your choice. Ember does not automatically compact from this recommendation, interrupt a
running turn, start a worker, or change your model. Kiln’s existing near-limit/overflow safety
compaction remains unchanged. Wait for the turn to finish, then choose **Compact**
to summarize older context while retaining recent messages. A conversation that already fits may have
nothing to compact. Dismiss hides the advice through further growth and polling; a new context prefix
(after compaction/reset) or a substantial drop in usage rearms it. Dismissal is local to the mounted
conversation view, not a permanent setting.

When a worker reaches about 100,000 current-context tokens, Kiln notifies its coordinator once
for that worker. The coordinator can wrap up the current task and assign substantial new work to a
fresh agent. Kiln never appends context reminders to the worker’s model requests, and neither
reopening nor compaction repeats the notice. No replacement worker is started automatically.
Notifications do not impose a spawn cooldown; independent burst-rate and hourly-budget safeguards remain.

A worker can report **Blocked**, **Incomplete**, or **Handoff needed** instead of claiming completion.
These outcomes pause the assignment without marking it complete. They remain visible in **Helpers**,
outside **Inactive Helpers**. Open the helper’s chat to review the evidence and next steps
before deciding whether to continue the work or assign a fresh helper. An unanswered question alone
still follows the normal Questions flow; an unfinished outcome never silently resumes work when a
previous question receives an answer.

For agents, `session report` requires `outcome` (`blocked`, `incomplete`, or `handoff-needed`) and the
same `task`, `summary`, `evidence`, and `remaining` fields as `complete`. Use `remaining` for the blocker
and next steps. Only a delivered outcome should use `complete`; all outcomes remain claims until
reviewed. Explicit `reopen` or a new human direction starts another assignment version and keeps the
previous outcome in the thread’s history.

## Tool approvals

With YOLO off, choose **Allow once**, **Allow similar…**, or **Deny**. Allow similar previews an exact command rule before saving; the header's **Rules** control lists and revokes remembered rules. Rules stay in one conversation and resolved working directory, never shared across a project or inherited by workers. Initial support is intentionally narrow and Linux-only; other commands retain one-time approvals. See [remembered command permissions](permission-rules.md) for the contract and exclusions.

[Sharing a chat with a guest](session-sharing.md) pauses remembered rules and turns off YOLO.
Review each file or shell action yourself. A guest can ask the bot about earlier messages even
though the browser only shows new ones.

## Providers

Open **Settings → Providers**, choose the Kiln instance, and paste a key. Credentials stay on that
instance (in its `auth.json`) and are never sent back to the Ember window; a connected provider shows
the credential type beside its name, and **Remove credential** forgets it. Ember offers the
provider's models in the composer picker once the key is saved and the instance's catalogue refresh
completes — usually within a second, in the background.

Sign-in is offered only where the flow can finish. Everything else, including the providers below,
is an API key.

### Vercel AI Gateway and Token Pass

Add **Vercel AI Gateway** once with an AI Gateway or Token Pass key. The model picker shows
**Vercel Token Pass** for a short list of featured models and **Vercel AI Gateway** for the full
catalog. Both use the same key. Choose **Refresh** if a featured model is missing from your computer.

The shortlist filters models, not spending. A standard key can fall back to paid Gateway credits.
To stay within your pass, select **Restrict to Token Pass only** when you
[create the key in Vercel](https://vercel.com/docs/ai-gateway/token-pass/getting-started).

### OpenRouter

- Provider row: **OpenRouter**. Key from <https://openrouter.ai/keys>.
- Environment variable for a standalone Kiln: `OPENROUTER_API_KEY`.
- Model ids are OpenRouter's own routes, `vendor/model`, for example `anthropic/claude-sonnet-5.5`.
  With a key, the list is filtered by `GET /models/user`, so a model your account cannot use is not
  offered.
- Hearth ships OpenRouter's catalogue, so the picker is populated offline as well; the account read
  only narrows it.

### DeepInfra

- Provider row: **DeepInfra**. Key from <https://deepinfra.com/dash/api_keys>.
- Environment variable for a standalone Kiln: `DEEPINFRA_API_KEY`.
- Endpoint: `https://api.deepinfra.com/v1/openai` (OpenAI-compatible).
- Model ids are DeepInfra's routes, `vendor/model`, for example `Qwen/Qwen3-32B` or
  `anthropic/claude-opus-4-7`. The id is what is sent on the wire; the picker shows the part after
  the slash.
- The list is read from `GET /models` and cached on the instance, so it survives a restart and a
  refresh failure. Only chat models are listed — DeepInfra's embeddings, rerankers, image, video and
  speech models are not chat models and would fail on send.
- Context window, output limit and pricing come from the same response (prices are US dollars per
  million tokens). A model whose entry is missing one of those reports 0 cost or a stated default
  rather than an invented number.

## Keyboard controls

Use Cmd on macOS and Ctrl elsewhere. Tooltips show shortcuts on the relevant controls.

| Shortcut | Action |
| --- | --- |
| `Cmd/Ctrl+K` | Search sessions and notes, or start a new bot |
| `Cmd/Ctrl+1–9` | Activate an open session slot |
| `Cmd/Ctrl+F` within a column | Find in the conversation, including offscreen history |
| `Enter` | Send, or queue a follow-up while the chat is busy |
| `Shift+Enter` | Insert a new line |
| `Option/Alt+Enter` | Steer now instead of queueing a follow-up |
| `Cmd/Ctrl+Enter` | Save composer text as a note in an existing chat |
| `Up` in an empty composer | Recall your last sent message |
| `Cmd/Ctrl+Alt+C` with transcript text selected | Open a comment on the selection |

## Local data and model experience

The default desktop data directory is `~/.ember`. `EMBER_DATA_DIR` gives a development build its own
data and Chromium profile; OpenChamber configuration remains separate.

| Location | Purpose |
| --- | --- |
| `~/.ember/settings.json` | Appearance, workspace, drafts, model choices, notes, pins and remote-access settings |
| `~/.ember/model-stats.json` | Observed model-call metadata and personal ratings |
| `~/.ember/hearth.sqlite` | Included Kiln’s conversation history |
| `~/.ember/hearth.token` | Included Kiln’s bearer token; some CLI setups also keep `ember.token` |
| `~/.config/openchamber/settings.json` | OpenChamber instance discovery; read by Ember |

Keep settings and tokens private: settings can contain draft text and notes. Older settings under
`~/.config/ember` are migrated on launch.

Model scorecards use metadata from messages Ember already receives, not extra model evaluations.
They retain up to 10,000 observations from the last 90 days, without transcript text or tool
payloads. Clear observations and ratings in **Settings → Providers → Model experience**.

These are personal observations, not a benchmark or an automatic model router. Coverage is limited
to chats Ember has seen; missing costs remain unknown, and reported durations may include tools or
waiting. Helpful / Not helpful ratings reflect your assessment of a reply.

Scheduled runs can hide themselves a day after finishing, controlled by **Settings → Conversations →
Auto-hide scheduled runs**. Working or open runs remain available, and hidden runs can be
found through Scheduled or Hidden sessions.
