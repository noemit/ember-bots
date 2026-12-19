# Notes for the next release

Work in flight that deserves a sentence in the release notes. This is a **scratchpad, not the
changelog**: it collects the things worth boasting about while they are fresh, in whatever order they
landed. When a release is prepared, the entries here are rewritten into one dated `CHANGELOG.md`
entry per `VERSIONING.md` and this file is emptied.

Keep each entry to what a person using Ember would notice, with the detail that makes it credible.
If something was fixed because it was wrong, say what was wrong — "it used to name sessions after the
first stray word" earns more than "session naming improved".

---

- The Android app opens your desktop bots over private HTTPS. It remembers the computer and
  uses your remote access password, without another model setup or API key. Keep Ember running
  on the computer. The phone does not run bots or send messages offline.
- A second computer can open the bots on another computer or container without a second API key,
  model choice or local workspace. Local setup still asks you to pick a model and confirm a folder.
- Returning to a 10,000-message chat took 55–57 ms instead of 73 ms in two local browser tests.
  Ember skips unchanged messages on refresh. Checking a connection to Kiln now reads at most
  one bot ID instead of preparing summaries for every bot.
- A short or repeated history page could make an earlier reply disappear. Ember now keeps it
  in view until the host returns the full conversation. Sending the same text twice also needs
  two separate confirmations.
- The phone web app downloads its public files in small batches. With 40 ms of simulated delay
  per request, installing those files took 0.65–0.70 seconds instead of 4.59. Removing duplicate
  interface libraries cut the local Apple silicon app from 430 to 386 MiB on disk.
- The speedups are in Ember, not the model. Only the background check for an unchanged chat
  exceeded 500× in testing. Browser startup, the first bot switch and scrolling were about the same.
- Following a link from one worker to another now switches the conversation and its controls
  together. The previous worker's Promote button used to linger in the new thread.
- Previously snoozed bots are back in the regular list and search. Hide and mute stay independent,
  and your drafts and reading marks are unchanged.
- Your messages use a deeper shade of the bot color with white text. The unread banner keeps a
  faint tint, and the chevron at the right edge folds the trays without moving the input.
