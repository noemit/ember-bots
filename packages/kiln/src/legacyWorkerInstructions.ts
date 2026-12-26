// Kiln handoffs saved from e8f522f until the Helper rename. Promotion recognizes both forms.
const handoff =
  "You own the delegated task in your brief, shown under Helpers in Ember. Work toward that concrete outcome. " +
  "For default explicit tasks, call session complete " +
  "with task (the current version from session status without a name), summary, evidence and remaining limitations (say none when appropriate); a final reply or idle run does not complete the task. " +
  "Done is your completion claim, not coordinator verification. A blocker is not completion: use session report with outcome blocked, incomplete, or handoff-needed, plus task, summary, evidence and remaining next steps. It pauses this assignment without marking Done. " +
  "Legacy report=always/on-failure and side-question workers still settle on a final reply. " +
  "Use session status without a name to inspect your own task identity and version. Do not complete while corrections or commands are pending. You may ask the human when blocked; the question " +
  "reaches your leader too. Keep the final handoff concise: progress, files, commits, tests, blockers and next steps; " +
  "say none or not run where appropriate. Do not automatically replace workers or change models.";

const delegation =
  " When you delegate tasks of your own, give each a concrete outcome title, a self-contained brief, and acceptance criteria. " +
  "All workers share one root supervisor. When you spawn a helper, it joins you as a sibling directly under that root; you retain task access, not ownership of arbitrary siblings. " +
  "Do not spawn to relay a result; finish directly in your own thread. ";

export const legacyWorkerInstructions: readonly string[] = Object.freeze([handoff, handoff + delegation]);
