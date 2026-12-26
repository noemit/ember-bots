import type { PiCustomProvider } from '../piApi';
import { customModelOptions, modelAdvanced } from '../../packages/kiln/src/custom-model-settings';
import type { PiQuestion } from '../lib/piMapping';
/**
 * The pi mock: an in-memory Hearth for `bun run dev:web`. It serves the same wire the real
 * host does (`piRequest`), emits the same `pi:<event>` invalidation hints main forwards,
 * parks approvals and questions the same way, and scripts faux turns (text, tool calls,
 * slow runs, steer) so the UI can be built against pi semantics before Hearth moves.
 *
 * The legacy OpenCode mock stays reachable at `?legacy` (see `src/dev/mockBridge.ts`).
 */
import { longDemoPrompt, longDemoReview, longDemoFollowUp } from './longMessages';
import { randomId } from '../lib/randomId';
import { parseDelegatorModels, parseAvatarOverrides, parseAvatarAssignments, mergeAvatarAssignments, parseMutedSessions } from '../../electron/transport';
import { generateToken } from '../../electron/tokenWords';
import { localUpdateCheckChoice, storedUpdateCheckConsent } from '../../electron/updateCheckConsent';
import type { EmberBridge, EmberSettings, EmberSettingsPatch, Instance, UpdateSnapshot } from '../types';

const ENDPOINT_ID = 'pi:hearth';
const ENDPOINT: Instance = {
  id: ENDPOINT_ID,
  label: 'ember-harness (mock)',
  kind: 'pi',
  url: 'http://127.0.0.1:3002',
  status: 'ready',
  attachable: true,
};

/**
 * `?outage` adds a second endpoint that is down. Nothing else in the mock can produce an
 * unreachable host, so the rail's "Not answering" row — and its Dismiss control — had no way to be
 * seen in a browser at all. It is `attachable: false` exactly like a real host that stopped
 * answering, so App lists its sessions as last-known rather than asking it again.
 */
const outageFixture = new URLSearchParams(window.location.search).has('outage');
const permissionRulesFixture = new URLSearchParams(window.location.search).get('permissionRules');
const permissionRules = new Map<string, import('../lib/permissionRules').PermissionRule[]>();
/**
 * `?fixture=firstrun` serves an empty world: no instance answering, nothing configured.
 *
 * The first-run guide exists for the state that is hardest to reproduce — nothing works yet — and
 * the mock normally supplies a healthy host for every other screen's sake. This is the one switch
 * that lets the guide be exercised (and e2e-tested) without a real broken install.
 */
const fixtureParam = new URLSearchParams(window.location.search).get('fixture');
const firstRunFixture = fixtureParam === 'firstrun';
/**
 * `?fixture=onboarding` is a healthy install whose guide has not been dismissed yet.
 *
 * The included Kiln is healthy. Connections added during setup are simulated in memory only.
 */
const onboardingFixture = fixtureParam === 'onboarding';
const OUTAGE_ENDPOINT: Instance = {
  id: 'pi:studio',
  label: 'Studio Mac',
  kind: 'pi',
  url: 'http://127.0.0.1:3009',
  status: 'unreachable',
  attachable: false,
};

type MockEntry = { id: number; kind: string; model?: Array<Record<string, unknown>> };

type MockApproval = {
  key: string;
  callId: string;
  tool: string;
  arguments: Record<string, unknown>;
  status: 'pending' | 'once' | 'always' | 'reject';
};

type MockQuestion = {
  key: string;
  question: string;
  options: string[];
  status: 'pending' | 'answered' | 'cancelled';
  answer?: string;
};

type MockConversation = {
  createdAt?: number;
  id: number;
  cwd: string;
  title?: string;
  archived?: number;
  model: { provider: string; modelId: string };
  thinkingLevel?: string;
  autoAccept: { enabled: boolean; allowed: string[] };
  /** Coagent role: a hidden crew `worker`, or an addressable `peer`. */
  kind?: 'worker' | 'peer';
  /** The immediate supervisor, distinct from the worker that requested a sibling. */
  lead?: { conversationId: number; host: string };
  creatorId?: number;
  /** Set on a worker once a human promoted it; the peer fork's conversation id. */
  promotedTo?: number;
  task?: import('../types').WorkerTask;
  /** Whether the conversation offers the delegation tool + leader section. */
  delegates?: boolean;
  entries: MockEntry[];
  nextEntry: number;
  busy: boolean;
  /** True while a compaction task is in flight (manual, threshold or overflow). */
  compacting: boolean;
  contextCompaction?: { entryId: number; reason: string };
  currentContextTokens?: number;
  /** Estimated older content before the latest user message; excludes system instructions/tools and usage totals. */
  currentContextHistoryTokens?: number;
  currentContextEpoch?: string;
  approvals: MockApproval[];
  questions: MockQuestion[];
  inbox: Array<{
    id: number;
    mode: 'steer' | 'followUp';
    content: MockContent;
    model?: { provider: string; modelId: string } | null;
    thinkingLevel?: string | null;
  }>;
  nextSubmission: number;
  /** Set while a run is parked on an approval or question. */
  parked?: { kind: 'approval' | 'question'; callId: string; followUp?: () => void };
  /** Set while a long-running tool step is in flight, so a stop can interrupt it. */
  /**
   * A tool call that is executing. `output` is what the *host* streams while it runs: Hearth's bash
   * tool calls `api.output()` per chunk, keeps the retained tail in `pi.live`'s slot, and the
   * transcript shows it live. Absent means "running, nothing written yet".
   */
  runningTool?: { callId: string; tool: string; output?: string };
  /**
   * The in-flight generation, as Hearth keeps it in `pi.live.generation.message`: reasoning and text
   * accumulate here while the turn runs and only become a durable entry when it ends. This is what a
   * `docs=1` tail read sees mid-turn.
   */
  liveGeneration?: { provider: string; model: string; thinking: string; text: string };
  /** Programs this conversation left running, as Hearth's `processes` summary carries them. */
  processes?: Array<{ pid: number; command: string; rssBytes: number; startedAt: number }>;
  timers: number[];
};

const minutes = (n: number): number => Date.now() - n * 60_000;
const text = (value: string): Array<Record<string, unknown>> => [{ type: 'text', text: value }];
const thinking = (value: string): Array<Record<string, unknown>> => [
  { type: 'thinking', thinking: value, thinkingSignature: 'mock' },
];
const toolCall = (callId: string, name: string, args: Record<string, unknown>): Array<Record<string, unknown>> => [
  { type: 'toolCall', id: callId, name, arguments: args },
];
// `?modelDrift` records a different model on the assistant entries than the conversation carries —
// a session whose model was switched after the turn ran. The context meter has to say "unknown"
// for it: the measured turn belongs to another model, so there is no honest percentage.
const modelDriftFixture = new URLSearchParams(window.location.search).has('modelDrift');

const assistantMessage = (
  content: Array<Record<string, unknown>>,
  stopReason = 'stop',
  at = Date.now()
): Record<string, unknown> => ({
  role: 'assistant',
  content,
  api: 'mock',
  provider: 'faux-hearth',
  model: modelDriftFixture ? 'glm-4.6-legacy' : 'glm-5.3-flash',
  usage: { input: 820, output: content.length * 40, cacheRead: 0, cacheWrite: 0, reasoning: 0, cost: { total: 0.0002 } },
  stopReason,
  timestamp: at,
});
const toolResult = (
  callId: string,
  name: string,
  output: string,
  isError = false,
  at = Date.now()
): Record<string, unknown> => ({
  role: 'toolResult',
  toolCallId: callId,
  toolName: name,
  content: text(output),
  isError,
  timestamp: at,
});
/** A user submission's content: text, or text with images — pi-ai's `UserMessage["content"]`. */
type MockContent = string | Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }>;

/** The plain text of a submission, for the scripted turn chooser. Images contribute nothing. */
const textOf = (content: MockContent): string =>
  typeof content === 'string'
    ? content
    : content
        .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
        .map((part) => part.text)
        .join(' ');

const userMessage = (content: MockContent, at = Date.now()): Record<string, unknown> => ({
  role: 'user',
  // Real Hearth stores text-only user input as a plain string, not a block array.
  content,
  timestamp: at,
});

let conversationSequence = 3;
let entrySequence = 100;
let submissionSequence = 50;
let callSequence = 0;
const nextCallId = (): string => `call_${(callSequence += 1)}`;
const nextEntryId = (): number => (entrySequence += 1);
const nextSubmissionId = (): number => (submissionSequence += 1);
const mockSubmissionEntries = new Map<number, { conversationId: number; entry: number }>();
const mockRequestReceipts = new Map<string, unknown>();
let annotationFullHistoryWalks = 0;
let annotationSaveFailures = 0;
const annotationSaveReleases: Array<() => void> = [];
if (new URLSearchParams(window.location.search).has('failQuoteSave')) Object.assign(window, { releaseAnnotationLinkSave: () => annotationSaveReleases.shift()?.() });

// `?staleBusy` simulates the client's stale idle read: a follow-up parks in the inbox server-side
// while the summary still reports idle, so the client only learns it was queued from the response.
// Exercises the send path that must reveal a queued message in the queue, never the transcript.
const staleBusyFixture = new URLSearchParams(window.location.search).has('staleBusy');

// `?promoted` adds a worker that a human already promoted (plus its peer), so the strip's
// peer-link row and the rail's newly visible peer can be exercised in dev:web without promoting.
const promotedFixture = new URLSearchParams(window.location.search).has('promoted');
/** `?compactNoop`: the host accepts a compaction and then does nothing at all. */
const compactNoopFixture = new URLSearchParams(window.location.search).has('compactNoop');

// `?unpricedCost` makes the mock's usage ledger total zero while its entries carry usage — the live
// anomaly the cost badge exists for (a model the provider doesn't price). It exercises the badge's
// "Cost unknown" state without a host that actually refuses to price anything.
const unpricedCostFixture = new URLSearchParams(window.location.search).has('unpricedCost');

// Submit fixtures for the send path: a bridge that answers slowly (a request stays in flight for
// as long as the real one may), and one that refuses. Both exist so the transcript's delivery row
// can be exercised without a live Hearth.
const SLOW_SUBMIT_MS = 24_000;
const slowSubmitFixture = new URLSearchParams(window.location.search).has('slowSubmit');
const failSubmitFixture = new URLSearchParams(window.location.search).has('failSubmit');

// Create fixtures for a new agent's draft. The create is the other slow round trip, and the one that
// used to leave the pane looking inert: `?slowCreate` holds the answer until the test says go (or
// eight seconds pass), `?failCreate` refuses like Hearth does for a folder that is not there, and
// `?dropCreate` creates the conversation but never delivers the answer — the ambiguous failure that
// must not become a second session on retry.
const SLOW_CREATE_MS = 8_000;
const slowCreateFixture = new URLSearchParams(window.location.search).has('slowCreate');
// Fails only the first create, so a retry can succeed: that is the flow the pane has to support
// (the folder was wrong, the person fixes the row, Try again starts the session).
const failCreateFixture = new URLSearchParams(window.location.search).has('failCreate');
let createAttempts = 0;
const dropCreateFixture = new URLSearchParams(window.location.search).has('dropCreate');
let createReleased = false;
let releaseCreateNow: (() => void) | null = null;
const waitForCreateRelease = async (): Promise<void> => {
  if (createReleased) return;
  await Promise.race([
    new Promise<void>((resolve) => {
      releaseCreateNow = resolve;
    }),
    new Promise<void>((resolve) => window.setTimeout(resolve, SLOW_CREATE_MS)),
  ]);
};
const releaseCreate = () => {
  createReleased = true;
  releaseCreateNow?.();
};

declare global {
  interface Window {
    emberCreateFixture?: { releaseCreate: () => void };
  }
}
if (slowCreateFixture) window.emberCreateFixture = { releaseCreate };

const makeConversation = (overrides: Partial<MockConversation> = {}): MockConversation => {
  // Named fixtures reserve explicit ids. New chats and promoted peers must never reuse one:
  // a collision would merge distinct identities in the rail and the shared-avatar handover.
  conversationSequence = Math.max(conversationSequence + 1, overrides.id ?? 0);
  return {
    id: conversationSequence,
    cwd: '/workspace/hearth',
    model: { provider: 'faux-hearth', modelId: 'glm-5.3-flash' },
    autoAccept: { enabled: false, allowed: [] },
    entries: [],
    nextEntry: 1,
    busy: false,
    compacting: false,
    approvals: [],
    questions: [],
    inbox: [],
    nextSubmission: 1,
    timers: [],
    ...overrides,
  };
};

const conversations: MockConversation[] = [];

// ---- Fixtures -----------------------------------------------------------------------

const fixtureA = makeConversation({
  id: 10,
  cwd: '/workspace/habit',
  title: 'Habit onboarding QA',
  entries: [
    { id: 1, kind: 'pi.user', model: [userMessage('QA the Habit onboarding flow.', minutes(40))] },
    {
      id: 2,
      kind: 'pi.assistant',
      model: [
        assistantMessage(
          [
            ...thinking('A checklist regression, most likely in the progress math.'),
            ...text(fixtureParam === 'annotation-markdown' ? '# Selection review\n\nStart with **bold words**, *gentle emphasis*, and `inline code` before continuing across a deliberately long paragraph that wraps onto another visual line in a narrow conversation column.\n\nNext paragraph keeps [the linked words](https://example.com) and the same source.\n\n- First list item with `same` code\n- Second list item ends here.\n\nUnsafe boundary:\n\n```text\nnot supported\n```\n\nAfter the code block.' : 'Found a regression: the step counter shows **3/2** on the last step.'),
          ],
          'stop',
          minutes(38)
        ),
      ],
    },
  ],
});

// Long annotation history: source passages remain addressable when virtual rows are unmounted.
if (fixtureParam === 'annotations' || fixtureParam === 'annotation-unloaded') {
  for (let index = 0; index < 120; index += 1) fixtureA.entries.push({ id: 1000 + index, kind: index % 2 ? 'pi.assistant' : 'pi.user', model: [index % 2 ? assistantMessage(text('Historical reply ' + index)) : userMessage('Historical prompt ' + index)] });
}

// A dedicated long-form study keeps the everyday short fixtures and their read-state scenarios intact.
if (fixtureParam === 'long-messages') {
  fixtureA.title = 'Long message layout study';
  fixtureA.entries = [
    { id: 1, kind: 'pi.user', model: [userMessage(longDemoPrompt, minutes(40))] },
    { id: 2, kind: 'pi.assistant', model: [assistantMessage(text(longDemoReview), 'stop', minutes(38))] },
    { id: 3, kind: 'pi.user', model: [userMessage('Walk through the same ideas from the perspective of someone returning after a day away. Keep the explanation detailed so we can compare two long replies.', minutes(37))] },
    { id: 4, kind: 'pi.assistant', model: [assistantMessage(text(longDemoFollowUp), 'stop', minutes(35))] },
  ];
}

if (fixtureParam === 'doc-exploration' || fixtureParam === 'doc-exploration-legacy') {
  fixtureA.title = 'Document Exploration QA';
  fixtureA.delegates = fixtureParam === 'doc-exploration';
  fixtureA.entries = [
    {
      id: 1,
      kind: 'pi.user',
      model: [
        userMessage(
          'Check docs/plan.md and docs/report.html alongside https://example.com/public.html and missing.md.',
          minutes(20)
        ),
      ],
    },
    {
      id: 2,
      kind: 'pi.assistant',
      model: [
        assistantMessage(
          [
            ...text(
              [
                '# Document Verification',
                '',
                'Inspect `docs/plan.md#phase-2` and [the HTML report](docs/report.html) before rollout.',
                '',
                'Also see bare docs/architecture.md#overview and external https://example.com/spec.html.',
                '',
                'Unverified items `missing.md`, `dup.md`, and `.env.local.md` must stay plain text.',
                '',
                '```markdown',
                'docs/plan.md',
                '```',
              ].join('\n')
            ),
          ],
          'stop',
          minutes(18)
        ),
      ],
    },
    {
      id: 3,
      kind: 'pi.assistant',
      model: [
        assistantMessage(
          [
            ...toolCall('call_doc_read_ok', 'read', { path: 'docs/tool-notes.md' }),
            ...toolCall('call_doc_codemode_ok', 'codemode', { code: 'await tools.read({ path: "docs/nested-spec.md" });' }),
            ...toolCall('call_doc_read_err', 'read', { path: 'docs/missing-tool.md' }),
            ...toolCall('call_doc_bash', 'bash', { command: 'cat docs/secret.md' }),
          ],
          'toolUse',
          minutes(16)
        ),
      ],
    },
    {
      id: 4,
      kind: 'pi.tool-result',
      model: [toolResult('call_doc_read_ok', 'read', '# Tool Notes\nVerified via read tool.', false, minutes(16))],
    },
    {
      id: 5,
      kind: 'pi.tool-result',
      model: [
        {
          role: 'toolResult',
          toolCallId: 'call_doc_codemode_ok',
          toolName: 'codemode',
          content: text('ok'),
          isError: false,
          timestamp: minutes(16),
          details: {
            calls: [
              { id: 'c1', name: 'read', args: { path: 'docs/nested-spec.md' }, status: 'ok', durationMs: 12 },
            ],
          },
        },
      ],
    },
    {
      id: 6,
      kind: 'pi.tool-result',
      model: [toolResult('call_doc_read_err', 'read', 'ENOENT: missing-tool.md', true, minutes(16))],
    },
    {
      id: 7,
      kind: 'pi.tool-result',
      model: [toolResult('call_doc_bash', 'bash', 'secret', false, minutes(16))],
    },
    {
      id: 8,
      kind: 'pi.assistant',
      model: [
        assistantMessage(
          text(
            [
              'Extended targets: [Local File](file:///workspace/habit/docs/plan.md#phase-2), [My Notes](docs/My%20Notes.md#L3-L5), and [Localhost Notes](file://localhost/workspace/habit/docs/My%20Notes.md#L4).',
              '',
              'Blocked targets: [Remote Blocked](file://evil-host/share/plan.md) and [Unverified Local](file:///etc/passwd.md).',
            ].join('\n')
          ),
          'stop',
          minutes(15)
        ),
      ],
    },
  ];
}

const fixtureB = makeConversation({
  id: 11,
  cwd: '/workspace/channels',
  title: 'Remote access hardening',
  entries: [
    { id: 3, kind: 'pi.user', model: [userMessage('Review the Tailscale path and tighten auth.', minutes(90))] },
    {
      id: 4,
      kind: 'pi.assistant',
      model: [
        assistantMessage(
          [
            ...text('Reading the auth code now.'),
            ...toolCall('call_fixture_read', 'read', { path: 'src/remote.ts' }),
          ],
          'toolUse',
          minutes(88)
        ),
      ],
    },
    {
      id: 5,
      kind: 'pi.tool-result',
      model: [toolResult('call_fixture_read', 'read', 'export function startRemoteServer() { /* … */ }', false, minutes(88))],
    },
    {
      id: 6,
      kind: 'pi.assistant',
      model: [
        assistantMessage(
          [...text('The listener is correctly bound to Tailscale only. The dashboard is at http://localhost:5179 if you want to check from another machine.')],
          'stop',
          minutes(86)
        ),
      ],
    },
  ],
});

// Some stored tool steps are completed even though they are execution history, not replies.
if (fixtureParam === 'tool-unread') {
  fixtureB.entries[1].model![0].stopReason = 'stop';
  fixtureB.entries[3].id = 9;
  fixtureB.entries.splice(3, 0,
    { id: 7, kind: 'pi.assistant', model: [assistantMessage(
      toolCall('call_unread_check', 'bash', { command: 'bun test' }), 'stop', minutes(87)
    )] },
    { id: 8, kind: 'pi.tool-result', model: [toolResult('call_unread_check', 'bash', 'Tests passed', false, minutes(87))] }
  );
}

// An older host reuses an archived conversation when its schedule fires again.
if (fixtureParam === 'scheduled-archived') fixtureB.archived = minutes(100);

const fixtureC = makeConversation({
  id: 12,
  cwd: '/workspace/ember',
  title: 'Wire the pi mock',
  entries: [
    { id: 7, kind: 'pi.user', model: [userMessage('Wire the pi mock into dev:web.', minutes(12))] },
    {
      id: 8,
      kind: 'pi.assistant',
      model: [
        assistantMessage(
          [...text('About to delete the stale previews.'), ...toolCall('call_fixture_bash', 'bash', { command: 'vercel ls habit --meta stale=true' })],
          'toolUse',
          minutes(10)
        ),
      ],
    },
  ],
  approvals: [
    {
      key: 'fixture-approval',
      callId: 'call_fixture_bash',
      tool: 'bash',
      arguments: { command: permissionRulesFixture ? 'pwd' : 'vercel rm habit-preview-* --yes' },
      status: 'pending',
    },
  ],
});

const fixtureD = makeConversation({
  id: 13,
  cwd: '/workspace/research',
  title: 'Dataset shortlist',
  entries: [
    { id: 9, kind: 'pi.user', model: [userMessage('Shortlist research datasets.', minutes(300))] },
    {
      id: 10,
      kind: 'pi.assistant',
      model: [
        assistantMessage(
          toolCall('call_fixture_question', 'ask', {
            question: 'Which licence should the shortlist require? See https://example.com/licences',
            options: ['MIT', 'CC-BY', 'No preference'],
          }),
          'toolUse',
          minutes(299)
        ),
      ],
    },
  ],
  questions: [
    {
      key: 'fixture-question',
      question: 'Which licence should the shortlist require? See https://example.com/licences',
      options: ['MIT', 'CC-BY', 'No preference'],
      status: 'pending',
    },
  ],
  parked: { kind: 'question', callId: 'call_fixture_question' },
});

const fixtureE = makeConversation({
  id: 14,
  cwd: '/workspace/channels',
  title: 'Old thumbnail notes',
  archived: minutes(2_000),
  entries: [{ id: 10, kind: 'pi.assistant', model: [assistantMessage(text('Thumbnail notes from last week.'), 'stop', minutes(2_100))] }],
});

/** A 1×1 PNG, so a tool result can carry image content (the `view` tool / MCP screenshots). */
const TINY_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC';

/** A user turn carrying an image attachment, as pi-ai content blocks. */
const userImage = (value: string, data: string): MockContent => [
  { type: 'text', text: value },
  { type: 'image', data, mimeType: 'image/png' },
];

const fixtureF = makeConversation({
  id: 15,
  cwd: '/workspace/research',
  title: 'Screenshot review',
  entries: [
    { id: 11, kind: 'pi.user', model: [userMessage('Show me the dashboard.', minutes(20))] },
    {
      id: 12,
      kind: 'pi.assistant',
      model: [
        assistantMessage(
          [...text('Here is the dashboard.'), ...toolCall('call_fixture_view', 'view', { path: 'dashboard.png' })],
          'toolUse',
          minutes(19)
        ),
      ],
    },
    {
      id: 13,
      kind: 'pi.tool-result',
      model: [
        {
          role: 'toolResult',
          toolCallId: 'call_fixture_view',
          toolName: 'view',
          content: [{ type: 'image', data: TINY_PNG, mimeType: 'image/png' }],
          timestamp: minutes(19),
        },
      ],
    },
    // A second image in a *different* turn: the transcript viewer treats the conversation as one
    // gallery, so ←/→ and the on-screen buttons walk between turns.
    {
      id: 14,
      kind: 'pi.user',
      model: [
        userMessage(userImage('And this one from my phone.', TINY_PNG), minutes(18)),
      ],
    },
  ],
});

const fixtureG = makeConversation({
  id: 16,
  cwd: '/workspace/hearth',
  title: 'Crew: auth refactor',
  delegates: true,
  entries: [
    { id: 90, kind: 'pi.user', model: [userMessage('Refactor the auth module and split the work across the crew.', minutes(20))] },
    {
      id: 91,
      kind: 'pi.assistant',
      model: [
        assistantMessage(
          text('Spinning up two workers: one to parse the config, one to migrate the schema.'),
          'stop',
          minutes(19)
        ),
      ],
    },
    // Internal thread notice: never rendered as a visible transcript message or Crew report card.
    {
      id: 92,
      kind: 'hearth.thread-notice',
      model: [
        userMessage(
          '[crew] Crew report (generation 2): Parse config finished; Migrate schema needs a decision.',
          minutes(3)
        ),
      ],
    },
    {
      id: 93,
      kind: 'pi.assistant',
      model: [
        assistantMessage(
          text(new URLSearchParams(window.location.search).has('threads')
            ? '> Config parsing is complete.\n\nSource: [Parse config](/threads/17). Migrate schema needs your decision.'
            : 'Parse config is done. Migrate schema is blocked on a decision — open its chat to answer.'),
          'stop',
          minutes(3)
        ),
      ],
    },
  ],
});

// A busy worker: `busy` + a running tool, so its strip blob bounces and opening it shows the
// in-flight step. Ownerless with `kind: "worker"`, so the rail hides it by kind.
const fixtureH = makeConversation({
  id: 17,
  cwd: '/workspace/hearth',
  title: 'Parse config',
  kind: 'worker',
  // Workers are usually started with no reasoning at all: `off` is a level Hearth accepts but never
  // lists in a model's thinkingLevelMap, so this is the state that used to look "unavailable".
  thinkingLevel: 'off',
  lead: { conversationId: 16, host: 'local' },
  busy: true,
  entries: [
    { id: 94, kind: 'pi.user', model: [userMessage('Parse the config and report back.', minutes(6))] },
    {
      id: 95,
      kind: 'pi.assistant',
      model: [
        assistantMessage(
          [...text('Parsing the config now…'), ...toolCall('call_fixture_worker', 'bash', { command: 'bun run parse' })],
          'toolUse',
          minutes(5)
        ),
      ],
    },
  ],
  runningTool: { callId: 'call_fixture_worker', tool: 'bash' },
});

// A worker parked on a question: `needsInput` rolls up to the leader and shows the badge.
const fixtureI = makeConversation({
  id: 18,
  cwd: '/workspace/hearth',
  title: 'Migrate schema',
  kind: 'worker',
  lead: { conversationId: 16, host: 'local' },
  entries: [
    { id: 96, kind: 'pi.user', model: [userMessage('Migrate the schema.', minutes(4))] },
    {
      id: 97,
      kind: 'pi.assistant',
      model: [
        assistantMessage(
          toolCall('call_fixture_worker_ask', 'ask', { question: 'Drop the legacy column?', options: ['Yes', 'No'] }),
          'toolUse',
          minutes(4)
        ),
      ],
    },
  ],
  questions: [
    { key: 'worker-question', question: 'Drop the legacy column?', options: ['Yes', 'No'], status: 'pending' },
  ],
  parked: { kind: 'question', callId: 'call_fixture_worker_ask' },
});

conversations.push(fixtureA, fixtureB, fixtureC, fixtureD, fixtureE, fixtureF, fixtureG, fixtureH, fixtureI);

// Async Questions are durable host records, not parked calls or session summary flags.
const questionMutationReceipts = new Map<string, { payload: string; result: unknown }>();
const asyncQuestionFixture: PiQuestion[] = fixtureParam === 'async-questions' ? [
  { conversationId: '16', sourceTitle: 'Crew: auth refactor', key: 'own:decision', question: 'Keep the rollout gradual?', options: ['Gradual', 'All at once'], mode: 'async', revision: 1, status: 'pending', context: 'The bot can keep preparing the release while you decide.', recommendation: 'Start with a small group.', source: 'Release plan', origin: { conversationId: '16', sourceMessageId: 'e91' }, ancestry: [] },
  { conversationId: '81', sourceTitle: 'Backup audit', key: 'nested:decision', question: 'Keep the migration backup?', options: ['Keep', 'Remove'], mode: 'async', revision: 3, status: 'pending', context: 'This nested worker is not in the session listing.', recommendation: 'Keep it until the rollout is verified.', source: 'Backup audit · message e810', origin: { conversationId: '81', toolTaskId: 'nested:decision', sourceMessageId: 'e811', taskKey: 'backup-review', assignmentVersion: '81:1' }, ancestry: [{ conversationId: '18', title: 'Migrate schema' }, { conversationId: '16', title: 'Crew: auth refactor' }] },
  { conversationId: '81', sourceTitle: 'Backup audit', key: 'previous', question: 'Use a dry run first?', options: [], mode: 'async', revision: 1, status: 'answered', delivery: { requestId: 'prior', status: 'seen' }, answer: 'Yes, dry run first.', source: 'Backup audit', ancestry: [{ conversationId: '18', title: 'Migrate schema' }, { conversationId: '16', title: 'Crew: auth refactor' }] },
] : [];
if (fixtureParam === 'async-questions') {
  fixtureG.entries.find(entry => entry.id === 91)!.model = [assistantMessage(text('Spinning up two workers. Keep the rollout gradual?'), 'stop', minutes(19))];
  if (new URLSearchParams(window.location.search).has('askReceipt')) {
    // The receipt points to a second pending decision, not the shelf's default selection.
    const key = '182818';
    const question = 'Which release channel should get the preview?';
    const options = ['Canary channel', 'Internal channel'];
    const callId = 'call_release_channel';
    const receipt = JSON.stringify({ id: key, key, conversationId: '16', revision: 1, created: true });
    fixtureG.entries.push(
      { id: 100, kind: 'pi.assistant', model: [assistantMessage(toolCall(callId, 'ask', { action: 'create', question, options }), 'toolUse')] },
      { id: 101, kind: 'pi.tool-result', model: [toolResult(callId, 'ask', receipt)] },
    );
    asyncQuestionFixture.push({
      conversationId: '16', sourceTitle: fixtureG.title, key, question, options, mode: 'async', revision: 1,
      status: 'pending', origin: { conversationId: '16', sourceMessageId: 'e100' }, ancestry: [],
    });
  }
  fixtureI.questions = [];
  fixtureI.parked = undefined;
  conversations.push(makeConversation({ id: 81, title: 'Backup audit', cwd: '/workspace/hearth', kind: 'worker', lead: { conversationId: 18, host: 'local' }, entries: [{ id: 810, kind: 'pi.user', model: [userMessage('Review the backup policy.', minutes(2))] }, { id: 811, kind: 'pi.assistant', model: [assistantMessage(text('Keep the migration backup?'), 'stop', minutes(1))] }] }));
}

// Opt-in grandchild question: the root leader must surface decisions at any depth without
// exposing unrelated conversations' questions or changing the default crew fixtures.
if (fixtureParam === 'thread-questions') {
  fixtureI.delegates = true;
  conversations.push(makeConversation({
    id: 21,
    cwd: '/workspace/hearth',
    title: 'Audit migration',
    kind: 'worker',
    lead: { conversationId: 18, host: 'local' },
    entries: [
      { id: 210, kind: 'pi.user', model: [userMessage('Audit the migration.', minutes(2))] },
      { id: 211, kind: 'pi.assistant', model: [assistantMessage(toolCall(
        'call_fixture_nested_ask', 'ask', { question: 'Keep the migration backup?', options: ['Keep', 'Remove'] }
      ), 'toolUse', minutes(2))] },
    ],
    questions: [{ key: 'nested-question', question: 'Keep the migration backup?', options: ['Keep', 'Remove'], status: 'pending' }],
    parked: { kind: 'question', callId: 'call_fixture_nested_ask' },
  }));
}

// Flat workers can request siblings under root. Keep the older nested fixture readable too.
// Creator access to results never grants arbitrary sibling access.
if (fixtureParam === 'two-level-crew' || fixtureParam === 'flat-crew') {
  fixtureI.delegates = true;
  fixtureH.entries.push({ id: 220, kind: 'pi.assistant', model: [assistantMessage(
    text('The migration check is in [Audit migration](/threads/22); [Migrate schema](/threads/18) belongs to another requester.'),
    'stop', minutes(1)
  )] });
  const sibling = makeConversation({
    id: 22, cwd: '/workspace/hearth', title: 'Audit migration', kind: 'worker',
    lead: { conversationId: 16, host: 'local' }, creatorId: 17,
    entries: [
      { id: 220, kind: 'pi.user', model: [userMessage('Audit migration without changing the schema.', minutes(2))] },
      { id: 221, kind: 'pi.assistant', model: [assistantMessage(text('Audit complete; ready for review.'), 'stop', minutes(1))] },
    ],
  });
  const levelTwo = makeConversation({
    id: 23, cwd: '/workspace/hearth', title: 'Inspect migration', kind: 'worker',
    lead: { conversationId: fixtureParam === 'flat-crew' ? 16 : 17, host: 'local' }, creatorId: 17, busy: true,
    entries: [{ id: 230, kind: 'pi.user', model: [userMessage('Inspect the migration before the audit.', minutes(2))] }],
  });
  conversations.push(levelTwo);
  conversations.push(sibling);
}

// Explicit lifecycle study: replies and idle workers are deliberately not completion.
if (fixtureParam === 'task-lifecycle' || fixtureParam === 'task-outcomes') {
  fixtureH.task = { id: '17:1', title: 'Parse config outcome', status: 'working' };
  fixtureI.task = { id: '18:1', title: 'Migrate schema outcome', status: 'blocked' };
  for (const [id, status, title] of [
    [90, 'done', 'Publish migration guide'],
    [91, 'waiting', 'Check final reply without completion'],
    [92, 'stopped', 'Stopped audit'],
    [93, 'blocked', 'Dependency audit'],
    [95, 'failed', 'Failed audit'],
  ] as const) {
    const task: NonNullable<MockConversation['task']> = { id: String(id) + ':1', title, status };
    if (status === 'done') task.completion = {
      task: task.id, requestId: 'complete-guide', at: Date.now(),
      summary: 'Migration guide is ready.', evidence: 'docs/migration.md', remaining: 'Manual review remains.',
    };
    conversations.push(makeConversation({
      id, title: 'Renamed source chat ' + id, task, cwd: '/workspace/hearth', kind: 'worker',
      lead: { conversationId: 16, host: 'local' },
      entries: [{ id: id * 10, kind: 'pi.assistant', model: [assistantMessage(text('Final reply exists; this alone does not finish the assigned purpose.'), 'stop', minutes(2))] }],
    }));
  }
  conversations.push(makeConversation({ id: 94, title: 'Legacy finished chat', cwd: '/workspace/hearth', kind: 'worker', lead: { conversationId: 16, host: 'local' } }));
}

// Unfinished execution outcomes are durable, inspectable and never Completed.
if (fixtureParam === 'task-outcomes') {
  for (const [index, outcome] of (['blocked', 'incomplete', 'handoff-needed'] as const).entries()) {
    const id = 96 + index;
    const task: NonNullable<MockConversation['task']> = {
      id: String(id) + ':1', title: ['Review deployment access', 'Finish navigation coverage', 'Review animation handoff'][index], status: outcome,
      completion: { outcome, task: String(id) + ':1', requestId: 'outcome-' + id, at: Date.now(),
        summary: 'The worker paused before delivering the requested outcome.', evidence: 'Focused checks passed; full verification remains.',
        remaining: 'Review the source chat and assign the next step.' },
    };
    conversations.push(makeConversation({ id, title: task.title, task, cwd: '/workspace/hearth', kind: 'worker',
      lead: { conversationId: 16, host: 'local' },
      entries: [{ id: id * 10, kind: 'pi.assistant', model: [assistantMessage(text('Handoff evidence is available here. No success claimed.'), 'stop', minutes(2))] }],
    }));
  }
}

// A worker a human already promoted (`?promoted`): the strip row links to the peer fork and the
// peer shows in the rail, while the worker itself stays hidden.
const fixturePromotedWorker = makeConversation({
  id: 19,
  cwd: '/workspace/hearth',
  title: 'Harness audit',
  kind: 'worker',
  lead: { conversationId: 16, host: 'local' },
  promotedTo: 20,
  entries: [
    { id: 98, kind: 'pi.user', model: [userMessage('Audit the harness scripts.', minutes(30))] },
    {
      id: 99,
      kind: 'pi.assistant',
      model: [assistantMessage(text('Audit complete — two scripts need guards.'), 'stop', minutes(28))],
    },
  ],
});

const fixturePromotedPeer = makeConversation({
  id: 20,
  cwd: '/workspace/hearth',
  title: 'Harness improver',
  kind: 'peer',
  lead: { conversationId: 16, host: 'local' },
  delegates: true,
  entries: [
    { id: 200, kind: 'pi.user', model: [userMessage('Keep the harness improving.', minutes(28))] },
    {
      id: 201,
      kind: 'pi.assistant',
      model: [assistantMessage(text('I guard the scripts and tighten them over time.'), 'stop', minutes(27))],
    },
  ],
});

if (promotedFixture) conversations.push(fixturePromotedWorker, fixturePromotedPeer);
if (fixtureParam === 'doc-exploration') {
  conversations.push(
    makeConversation({
      id: 24,
      cwd: '/workspace/habit',
      title: 'Docs review worker',
      kind: 'worker',
      lead: { conversationId: 10, host: 'local' },
      task: { id: '24:1', title: 'Review docs links', status: 'waiting' },
      entries: [
        { id: 240, kind: 'pi.user', model: [userMessage('Verify docs in this worker thread.', minutes(12))] },
        {
          id: 241,
          kind: 'pi.assistant',
          model: [
            assistantMessage(
              text('Checked `docs/plan.md#phase-2` and [My Notes](docs/My%20Notes.md#L3-L5) inside the worker.'),
              'stop',
              minutes(11)
            ),
          ],
        },
      ],
    })
  );
}

// The local agent name registry (`hearth.agents`): names are display-unique per host, so a second
// promotion of the same name is rejected. In memory for the mock's lifetime.
const agentNames = new Map<string, number>();

/**
 * Register a conversation the way Hearth does since 0.38.0: automatically, under its title, with a
 * numeric suffix when the title is taken, and reusing a row that already points at this conversation.
 * A spawned session therefore has a name the moment it exists — which is what the directory lists.
 */
const autoRegister = (conversation: MockConversation): string => {
  for (const [name, id] of agentNames) if (id === conversation.id) return name;
  const base = (conversation.title ?? '').trim() || `Bot ${conversation.id}`;
  let name = base;
  for (let attempt = 2; agentNames.has(name); attempt += 1) name = `${base} ${attempt}`;
  agentNames.set(name, conversation.id);
  return name;
};

/** Every fixture hands out its own id; a spawned conversation is created above the highest one. */
const FIXTURE_IDS = Math.max(0, ...conversations.map((conversation) => conversation.id));

// A host whose registry is not empty: Hearth registers every spawned session automatically, so a
// crew has names the moment it exists. Seeded here so `GET /directory` is never a lie in dev:web.
// A host registers every spawned session — but only the ones an agent created. The fixtures that
// stand for sessions a *human* started (and the promoted peer, which is registered by its promote)
// deliberately stay out of the registry, so `?promoted` still exercises the strip's peer link rather
// than promoting the peer a second time.
[fixtureH, fixtureI].forEach(autoRegister);

// ---- Events -------------------------------------------------------------------------

const eventListeners = new Set<(event: unknown) => void>();
type PiEventType =
  | 'run_start'
  | 'view'
  | 'run_end'
  | 'message_start'
  | 'message_update'
  | 'message_end'
  | 'turn_end'
  | 'tool_execution_update'
  | 'submission'
  | 'usage_changed'
  | 'inbox_update'
  | 'compaction_start'
  | 'compaction_end';
const emit = (conversationId: number, type: PiEventType): void => {
  const hint = { instanceId: ENDPOINT_ID, type: `pi:${type}`, sessionId: String(conversationId) };
  eventListeners.forEach((listener) => listener(hint));
};

// ---- Run scripting ------------------------------------------------------------------

const schedule = (conversation: MockConversation, delay: number, run: () => void): void => {
  const timer = window.setTimeout(() => {
    conversation.timers = conversation.timers.filter((entry) => entry !== timer);
    run();
  }, delay);
  conversation.timers.push(timer);
};

const finishRun = (conversation: MockConversation): void => {
  conversation.busy = false;
  conversation.parked = undefined;
  // A settled turn is no longer in flight; Hearth drops the slot when the entry lands.
  conversation.liveGeneration = undefined;
  emit(conversation.id, 'run_end');
  emit(conversation.id, 'usage_changed');
  const next = conversation.inbox.shift();
  if (next) {
    if (next.model) conversation.model = next.model;
    if (next.thinkingLevel !== undefined) {
      conversation.thinkingLevel = next.thinkingLevel === null ? undefined : next.thinkingLevel;
    }
    emit(conversation.id, 'inbox_update');
    emit(conversation.id, 'submission');
    startRun(conversation, next.content, next.id);
  }
};

const parkApproval = (conversation: MockConversation, tool: string, args: Record<string, unknown>, after: () => void): void => {
  const callId = nextCallId();
  conversation.entries.push({
    id: nextEntryId(),
    kind: 'pi.assistant',
    model: [assistantMessage(toolCall(callId, tool, args), 'toolUse')],
  });
  emit(conversation.id, 'message_end');
  if (conversation.autoAccept.enabled || conversation.autoAccept.allowed.includes(tool)) {
    schedule(conversation, 200, () => {
      acceptApproval(conversation, callId, after);
    });
    return;
  }
  const key = String(nextEntryId());
  conversation.approvals.push({ key, callId, tool, arguments: args, status: 'pending' });
  conversation.parked = { kind: 'approval', callId, followUp: after };
  emit(conversation.id, 'turn_end');
};

const acceptApproval = (conversation: MockConversation, callId: string, after: () => void): void => {
  const approval = conversation.approvals.find((entry) => entry.callId === callId);
  const tool = approval?.tool ?? 'tool';
  const command = typeof approval?.arguments.command === 'string' ? approval.arguments.command : undefined;
  conversation.entries.push({
    id: nextEntryId(),
    kind: 'pi.tool-result',
    model: [toolResult(callId, tool, tool === 'bash' && command ? `${command}\n` : 'ok')],
  });
  emit(conversation.id, 'tool_execution_update');
  emit(conversation.id, 'message_end');
  schedule(conversation, 350, () => {
    conversation.entries.push({
      id: nextEntryId(),
      kind: 'pi.assistant',
      model: [assistantMessage(text('Done. The tool ran and I carried on.'))],
    });
    emit(conversation.id, 'message_end');
    emit(conversation.id, 'turn_end');
    after();
  });
};

const replyApprovalMock = (conversation: MockConversation, key: string, decision: 'once' | 'always' | 'reject'): boolean => {
  const approval = conversation.approvals.find((entry) => entry.key === key);
  if (!approval || approval.status !== 'pending') return false;
  approval.status = decision;
  if (decision === 'always') {
    conversation.autoAccept.enabled = true;
  }
  const followUp = conversation.parked?.followUp ?? (() => finishRun(conversation));
  conversation.parked = undefined;
  if (decision === 'reject') {
    conversation.entries.push({
      id: nextEntryId(),
      kind: 'pi.tool-result',
      model: [toolResult(approval.callId, approval.tool, 'The user rejected this tool call.', true)],
    });
    emit(conversation.id, 'tool_execution_update');
    schedule(conversation, 200, () => {
      conversation.entries.push({
        id: nextEntryId(),
        kind: 'pi.assistant',
        model: [assistantMessage(text('Understood — I will not run that.'))],
      });
      emit(conversation.id, 'message_end');
      emit(conversation.id, 'turn_end');
      finishRun(conversation);
    });
    return true;
  }
  acceptApproval(conversation, approval.callId, followUp);
  return true;
};

const parkQuestion = (conversation: MockConversation, question: string, options: string[]): void => {
  const callId = nextCallId();
  conversation.entries.push({
    id: nextEntryId(),
    kind: 'pi.assistant',
    model: [assistantMessage(toolCall(callId, 'ask', { question, options }), 'toolUse')],
  });
  emit(conversation.id, 'message_end');
  const key = String(nextEntryId());
  conversation.questions.push({ key, question, options, status: 'pending' });
  conversation.parked = {
    kind: 'question',
    callId,
    followUp: () => finishRun(conversation),
  };
  emit(conversation.id, 'turn_end');
};

const replyQuestionMock = (conversation: MockConversation, key: string, answer: string | null): boolean => {
  const question = conversation.questions.find((entry) => entry.key === key);
  if (!question || question.status !== 'pending') return false;
  question.status = answer === null ? 'cancelled' : 'answered';
  if (answer !== null) question.answer = answer;
  const callId = conversation.parked?.callId ?? 'call_unknown';
  conversation.entries.push({
    id: nextEntryId(),
    kind: 'pi.tool-result',
    model: [
      toolResult(callId, 'ask', answer === null ? 'The user dismissed this question.' : `The user answered: ${answer}`, answer === null),
    ],
  });
  emit(conversation.id, 'tool_execution_update');
  const followUp = conversation.parked?.followUp;
  conversation.parked = undefined;
  schedule(conversation, 250, () => {
    conversation.entries.push({
      id: nextEntryId(),
      kind: 'pi.assistant',
      model: [assistantMessage(text(answer === null ? 'No problem — moving on.' : `Got it: ${answer}.`))],
    });
    emit(conversation.id, 'message_end');
    emit(conversation.id, 'turn_end');
    (followUp ?? (() => finishRun(conversation)))();
  });
  return true;
};

/** One scripted faux turn chosen from the prompt's text. */
const startRun = (conversation: MockConversation, content: MockContent, queuedId?: number): number => {
  const submissionId = queuedId ?? nextSubmissionId();
  conversation.busy = true;
  // A session spawned by the crew tool gets its name at spawn, the way Hearth does it since 0.38.0.
  // The first message a spawner sends is its brief, which is where the title comes from (a spawned
  // conversation is created without one), so registration happens here rather than at creation.
  // Only a conversation that is still being *born* takes its title from the brief: the crew tool
  // creates it titleless and posts the brief right after. Giving a title to one the human already
  // named was wrong — taking a question on a worker renamed it after the question.
  if (conversation.kind && conversation.id > FIXTURE_IDS && !conversation.title) {
    const brief = textOf(content).replace(/\s+/g, ' ').trim();
    conversation.title = brief.length > 48 ? `${brief.slice(0, 45).trimEnd()}…` : brief || undefined;
    autoRegister(conversation);
  }
  const entryId = nextEntryId();
  conversation.entries.push({ id: entryId, kind: 'pi.user', model: [userMessage(content)] });
  mockSubmissionEntries.set(submissionId, { conversationId: conversation.id, entry: entryId });
  emit(conversation.id, 'run_start');
  emit(conversation.id, 'message_start');
  emit(conversation.id, 'submission');

  const lower = textOf(content).toLowerCase();
  const slow = lower.includes('slow');
  // A long "slow" window so the busy state survives a state/session poll in tests.
  const delay = slow ? 12_000 : 550;

  if (lower.includes('bash') || lower.includes('run `') || lower.includes('delete')) {
    schedule(conversation, 300, () =>
      parkApproval(conversation, 'bash', { command: 'echo hearth-mock' }, () => finishRun(conversation))
    );
    return submissionId;
  }
  if (lower.includes('interrupt')) {
    // A long tool step stays running until the user stops the run; the abort turns it into an
    // interrupted tool-result, which the transcript renders as `[step interrupted]`.
    const callId = nextCallId();
    conversation.entries.push({
      id: nextEntryId(),
      kind: 'pi.assistant',
      model: [assistantMessage(toolCall(callId, 'bash', { command: 'sleep 100' }), 'toolUse')],
    });
    emit(conversation.id, 'message_end');
    conversation.runningTool = { callId, tool: 'bash' };
    emit(conversation.id, 'tool_execution_update');
    return submissionId;
  }
  if (lower.includes('live tail')) {
    // A command whose output arrives while it runs, the shape Hearth's bash tool produces:
    // `api.output()` → the `pi.live` slot → a `tool_execution_update` hint per flush. The row must
    // show those lines as they land, and then be replaced by the settled result.
    const callId = nextCallId();
    conversation.entries.push({
      id: nextEntryId(),
      kind: 'pi.assistant',
      model: [assistantMessage(toolCall(callId, 'bash', { command: 'grep -c "^RC=" stage2.log' }), 'toolUse')],
    });
    emit(conversation.id, 'message_end');
    conversation.runningTool = { callId, tool: 'bash', output: '' };
    emit(conversation.id, 'tool_execution_update');
    const chunks = ['waiting for RC= in stage2.log\n', 'RC=0\n', 'FINAL-CUT-v2.iso\n'];
    chunks.forEach((chunk, index) => {
      schedule(conversation, 500 * (index + 1), () => {
        if (!conversation.runningTool) return;
        conversation.runningTool = {
          ...conversation.runningTool,
          output: (conversation.runningTool.output ?? '') + chunk,
        };
        emit(conversation.id, 'tool_execution_update');
      });
    });
    // A comfortable gap after the last chunk: a command's output streams for a while and then
    // settles, and a test watching the live tail needs to see the last line before it is replaced.
    schedule(conversation, 500 * chunks.length + 1_500, () => {
      const output = conversation.runningTool?.output ?? '';
      conversation.runningTool = undefined;
      conversation.entries.push({
        id: nextEntryId(),
        kind: 'pi.tool-result',
        model: [toolResult(callId, 'bash', output)],
      });
      emit(conversation.id, 'message_end');
      finishRun(conversation);
    });
    return submissionId;
  }
  if (lower.includes('failing grep')) {
    // The shape a `grep`-style command fails in: a long retained log, exit 1, and the line worth
    // reading past the old 400-character cut. The row must show the whole thing and name the code.
    const callId = nextCallId();
    const output = [
      ...Array.from({ length: 12 }, (_, i) => `waiting for RC= … attempt ${i + 1}`),
      'RC=[missing]',
      'FINAL-CUT-v2.iso   1.8 MB',
    ].join('\n');
    conversation.entries.push({
      id: nextEntryId(),
      kind: 'pi.assistant',
      model: [assistantMessage(toolCall(callId, 'bash', { command: 'grep "^RC=" stage2.log' }), 'toolUse')],
    });
    schedule(conversation, 300, () => {
      conversation.entries.push({
        id: nextEntryId(),
        kind: 'pi.tool-result',
        model: [
          {
            ...toolResult(callId, 'bash', output, true),
            details: {
              exitCode: 1,
              truncated: true,
              diagnostics: [{ severity: 'error', code: 'exit_code', message: 'Command exited with code 1' }],
            },
          },
        ],
      });
      emit(conversation.id, 'message_end');
      finishRun(conversation);
    });
    return submissionId;
  }
  if (lower.includes('ask') || lower.includes('which')) {
    schedule(conversation, 300, () =>
      parkQuestion(conversation, 'Which option should I take?', ['Option A', 'Option B'])
    );
    return submissionId;
  }

  const reply =
    lower.includes('hello') || lower.includes('hi')
      ? 'Hello! ember-harness is listening.'
      : `Echo from Hearth: ${content}`;
  // Stream the generation the way Hearth does: into `pi.live.generation.message`, not into an
  // entry. A `docs=1` tail read sees the reasoning grow mid-turn; only the end of the turn turns it
  // into a durable `pi.assistant` entry. Tests that assert live reasoning rely on this split.
  const provider = conversation.model.provider;
  const model = conversation.model.modelId;
  conversation.liveGeneration = {
    provider,
    model,
    thinking: `The user said: ${content}`,
    text: '',
  };
  schedule(conversation, delay * 0.4, () => {
    if (conversation.liveGeneration) conversation.liveGeneration.thinking += ' (still thinking…)';
    emit(conversation.id, 'message_update');
  });
  schedule(conversation, delay * 0.7, () => {
    if (conversation.liveGeneration) conversation.liveGeneration.text = reply;
    emit(conversation.id, 'message_update');
  });
  schedule(conversation, delay, () => {
    const live = conversation.liveGeneration;
    conversation.liveGeneration = undefined;
    conversation.entries.push({
      id: nextEntryId(),
      kind: 'pi.assistant',
      model: [assistantMessage([...thinking(live?.thinking ?? 'Composing a short reply.'), ...text(reply)])],
    });
    emit(conversation.id, 'message_end');
    emit(conversation.id, 'turn_end');
    finishRun(conversation);
  });
  return submissionId;
};


// ---- Wire -----------------------------------------------------------------------------

/**
 * What Hearth's usage ledger would total for this conversation: the sum of its turns' reported
 * cost, `0` for one that has never run.
 */
const ledgerCostOf = (conversation: MockConversation): number => {
  if (unpricedCostFixture) return 0;
  return conversation.entries.reduce((total, entry) => {
    const cost = (entry.model?.[0]?.usage as { cost?: { total?: number } } | undefined)?.cost?.total;
    return total + (typeof cost === 'number' ? cost : 0);
  }, 0);
};

const summaryOf = (conversation: MockConversation): Record<string, unknown> => ({
  id: conversation.id,
  task: conversation.task,
  cwd: conversation.cwd,
  ...(conversation.createdAt !== undefined ? { createdAt: conversation.createdAt } : {}),
  model: conversation.model,
  thinkingLevel: conversation.thinkingLevel,
  ...(conversation.title ? { title: conversation.title } : {}),
  ...(conversation.archived ? { archived: conversation.archived } : {}),
  ...(conversation.kind ? { kind: conversation.kind } : {}),
  ...(conversation.lead ? { lead: conversation.lead } : {}),
  ...(conversation.creatorId !== undefined ? { creatorId: conversation.creatorId } : {}),
  ...(conversation.promotedTo !== undefined ? { promotedTo: conversation.promotedTo } : {}),
  ...(conversation.delegates ? { delegates: conversation.delegates } : {}),
  // Hearth computes this from the pending approval + question docs; mirror it so the crew strip
  // needs no per-worker reads.
  needsInput:
    conversation.approvals.some((entry) => entry.status === 'pending') ||
    conversation.questions.some((entry) => entry.status === 'pending'),
  // Hearth reports the newest entry's ordinal, and Ember's read marks use that same number: a
  // summary whose `lastEntryId` disagreed with the entries would make every transcript look read
  // (or permanently unread). Entries are the source, in both places.
  lastEntryId: conversation.entries.length ? Math.max(...conversation.entries.map((entry) => entry.id)) : undefined,
  updatedAt: Math.max(
    ...conversation.entries.map((entry) => Number((entry.model?.[0]?.timestamp as number) ?? 0)),
    0
  ),
  busy: conversation.busy,
  autoAccept: conversation.autoAccept.enabled,
  compacting: conversation.compacting,
  contextCompaction: conversation.contextCompaction,
  currentContextTokens: conversation.currentContextTokens,
  currentContextHistoryTokens: conversation.currentContextHistoryTokens,
  currentContextEpoch: conversation.currentContextEpoch,
  // Hearth sends `cost` on every summary; the mock has to as well, or the badge's "never ran" and
  // "unknown" states are indistinguishable in dev:web.
  cost: ledgerCostOf(conversation),
  ...(conversation.processes?.length ? { processes: {
    count: conversation.processes.length,
    rssBytes: conversation.processes.reduce((sum, entry) => sum + entry.rssBytes, 0),
    items: conversation.processes.slice(0, 5),
  } } : {}),
});

const docsOf = (conversation: MockConversation): Record<string, unknown> => {
  const live = conversation.liveGeneration;
  return {
    'pi.agent': { model: conversation.model, thinkingLevel: conversation.thinkingLevel, cwd: conversation.cwd },
    'pi.live':
      conversation.runningTool || conversation.parked || conversation.busy || live
        ? {
            run: { taskId: 1, inputs: [1] },
            ...(conversation.runningTool
              ? {
                  tools: [
                    {
                      callId: conversation.runningTool.callId,
                      name: conversation.runningTool.tool,
                      status: 'running',
                      ...(conversation.runningTool.output === undefined
                        ? {}
                        : { output: conversation.runningTool.output }),
                    },
                  ],
                }
              : {}),
            // `generation.message` is the streaming assistant message; the mapper reads its content
            // blocks, so a thinking block mid-turn is exactly what the transcript should show.
            ...(live
              ? {
                  generation: {
                    message: {
                      role: 'assistant',
                      provider: live.provider,
                      model: live.model,
                      content: [
                        ...(live.thinking ? [{ type: 'thinking', thinking: live.thinking }] : []),
                        ...(live.text ? [{ type: 'text', text: live.text }] : []),
                      ],
                      timestamp: 0,
                    },
                  },
                }
              : {}),
          }
        : {},
    'pi.inbox': { items: conversation.inbox },
    'hearth.auto-accept': conversation.autoAccept,
    'hearth.approvals': {
      items: Object.fromEntries(conversation.approvals.map((entry) => [entry.key, { ...entry, conversationId: String(conversation.id) }])),
    },
    'hearth.questions': {
      items: Object.fromEntries(conversation.questions.map((entry) => [entry.key, { ...entry, conversationId: String(conversation.id) }])),
    },
  };
};

const mockDeletedDocs = new Set<string>();
const mockDocs: Record<string, { kind: 'markdown' | 'html'; content: string }> = {
  '/workspace/habit/docs/plan.md': {
    kind: 'markdown',
    content: [
      '# Rollout Plan',
      '',
      'Raw HTML <script>window.__mdScriptExecuted = true;</script> must render as text or be stripped.',
      '',
      'External chart: ![Metrics Chart](https://evil.example/chart.png)',
      '',
      'External link: [Documentation](https://example.com/spec)',
      '',
      'Relative doc links: [Architecture](architecture.md#overview) and [Report](report.html).',
      '',
      'Forbidden escape link: [Outside Secret](../../etc/passwd.md).',
      '',
      '## Phase 2',
      '',
      'Rollout checklist details verified at Phase 2.',
    ].join('\n'),
  },
  '/workspace/habit/docs/architecture.md': {
    kind: 'markdown',
    content: [
      '# Architecture',
      '',
      '## Overview',
      '',
      'Isolated triple-lock document viewer architecture.',
    ].join('\n'),
  },
  '/workspace/habit/docs/My Notes.md': {
    kind: 'markdown',
    content: [
      '# My Notes',
      '',
      'Line 3 target',
      'Line 4 target',
      'Line 5 target',
      '',
      '- [x] Verified task item',
      '- [ ] Pending task item',
      '',
      '| Check | Status |',
      '| --- | --- |',
      '| Sandbox | Active |',
      '',
      '```ts',
      'const answer = 42;',
      '```',
    ].join('\n'),
  },
  '/workspace/habit/docs/tool-notes.md': {
    kind: 'markdown',
    content: '# Tool Notes\n\nVerified from a completed read tool call.\n',
  },
  '/workspace/habit/docs/nested-spec.md': {
    kind: 'markdown',
    content: '# Nested Spec\n\nVerified from a completed codemode nested read call.\n',
  },
  '/workspace/habit/docs/report.html': {
    kind: 'html',
    content: [
      '<!doctype html>',
      '<html>',
      '<head>',
      '<title>Adversarial Audit Report</title>',
      '<meta http-equiv="refresh" content="0;url=https://evil.example/meta-refresh">',
      '<base href="https://evil.example/base/">',
      '<link rel="stylesheet" href="https://evil.example/evil.css">',
      '<style>@import url("https://evil.example/import.css"); @\\69 mport "https://evil.example/css-escape.css"; body { color: #111; background: #fff; font-family: system-ui; } .card { padding: 12px; border: 1px solid #ccc; } .leak { background-image: url("https://evil.example/css-url.png"); }</style>',
      '</head>',
      '<body onload="window.__htmlExecuted = \'body-onload\'">',
      '<h1>Static Preview Report</h1>',
      '<div class="card"><p>Safe static content survives. <a href="#details">Jump to details</a></p></div>',
      '<script>window.__htmlExecuted = "script-tag"; try { fetch("https://evil.example/leak"); } catch {} try { window.__bridgeSeen = Boolean(window.parent?.ember); } catch {}</script>',
      '<noscript><img src="https://evil.example/noscript.png" onerror="window.__htmlExecuted = \'noscript\'" /><p>Fallback text</p></noscript>',
      '<img src="https://evil.example/tracker.png" onerror="window.__htmlExecuted = \'img-onerror\'" alt="Remote Chart" />',
      '<img src="./local-asset.png" alt="Local Diagram" />',
      '<a id="js-link" href="javascript:window.__htmlExecuted=\'js-href\'">JS Link</a>',
      '<a id="ext-link" href="https://evil.example/nav">External Link</a>',
      '<iframe src="https://evil.example/frame.html"></iframe>',
      '<form action="https://evil.example/submit"><input name="secret" value="1" /><button type="submit">Submit</button></form>',
      '<svg><style>@import url("https://evil.example/svg.css");</style><script>window.__htmlExecuted = "svg-script";</script></svg>',
      '<div id="root"></div>',
      '<h2 id="details">Details Section</h2>',
      '<p>Static section reached.</p>',
      '</body>',
      '</html>',
    ].join('\n'),
  },
};

const snapshotOf = (conversation: MockConversation): Record<string, unknown> => ({
  conversation: summaryOf(conversation),
  entries: conversation.entries,
  docs: docsOf(conversation),
});

/**
 * The entry id a `cursor` names, or `undefined` when it names none.
 *
 * The cursor is opaque to the client — it echoes back exactly what the host handed it — so the mock
 * defines its own: `{ before: id }`, "the page older than this entry". A cursor the mock cannot read
 * (absent, malformed, or one it never issued) means "start from the newest entry"; it must never be
 * read as "there is nothing older", which would silently truncate a transcript.
 */
const cursorBeforeOf = (raw: string | null): number | undefined => {
  if (!raw) return undefined;
  try {
    const before = (JSON.parse(raw) as { before?: unknown } | null)?.before;
    return typeof before === 'number' && Number.isFinite(before) ? before : undefined;
  } catch {
    return undefined;
  }
};

// `?fixture=hide-processes`: a leader and a worker, each with one program, so hiding the leader must
// stop both. `?processStopFail` makes the leader's stop answer 503 — the banner's Retry case — and
// `?processStopRefused` makes programs take SIGTERM and stay, which is the force question.
const hideProcessesFixture = fixtureParam === 'hide-processes';
if (fixtureParam === 'processes') {
  fixtureA.processes = [
    { pid: 71001, command: 'vite dev', rssBytes: 20 * 1024 * 1024, startedAt: Date.now() },
    { pid: 71002, command: 'bun test --watch', rssBytes: 12 * 1024 * 1024, startedAt: Date.now() },
  ];
}
const hideStopFailure = new URLSearchParams(window.location.search).has('processStopFail');
/** Programs that take SIGTERM and stay: the force question's state. */
const processStopRefused = new URLSearchParams(window.location.search).has('processStopRefused');
/** Every stop request the UI made, so a test can assert what was and was not asked for. */
const processStopCalls: Array<{ conversationId: number; pids: number[]; force: boolean }> = [];
if (hideProcessesFixture) {
  fixtureA.processes = [{ pid: 71001, command: 'vite --host 127.0.0.1', rssBytes: 20 * 1024 * 1024, startedAt: Date.now() }];
  fixtureH.processes = [{ pid: 71002, command: 'bun run parse --watch', rssBytes: 12 * 1024 * 1024, startedAt: Date.now() }];
}

const conversationById = (raw: string): MockConversation | undefined =>
  conversations.find((conversation) => String(conversation.id) === raw);

const piRequest = async (
  endpointId: string,
  path: string,
  init: { method?: string; body?: unknown } = {}
): Promise<{ ok: boolean; status: number; data: unknown }> => {
  const method = (init.method ?? 'GET').toUpperCase();
  const body = (init.body ?? {}) as Record<string, unknown>;
  const ok = (data: unknown, status = 200) => ({ ok: true, status, data });
  const fail = (status: number, error: string) => ({ ok: false, status, data: { error } });
  const url = new URL(path, 'http://mock');

  // The `?outage` endpoint is down: every request to it fails at the transport, the way a real
  // unreachable host does. Without this the mock answered for it and made an outage look healthy.
  if (outageFixture && endpointId === OUTAGE_ENDPOINT.id) {
    return fail(0, 'Ember → Studio Mac: the host is not answering');
  }
  if (url.pathname === '/health' && method === 'GET') return ok({ ok: true, service: 'hearth', version: 'mock' });
  const ollama = ollamaStates.get(endpointId);
  if (url.pathname === '/local-runtimes/ollama') {
    const baseUrl = method === 'DELETE' ? 'http://127.0.0.1:11434' : String(body.baseUrl ?? ollama?.baseUrl ?? 'http://127.0.0.1:11434');
    if (method === 'GET') return ok(ollama ?? { baseUrl, defaultBaseUrl: 'http://127.0.0.1:11434', customAddress: false, running: false, hasModels: false, models: [] });
    let address: URL;
    try { address = new URL(baseUrl); } catch { return fail(400, 'Kiln needs a complete Ollama service address. Check the address and Test / Refresh again.'); }
    if (!['http:', 'https:'].includes(address.protocol) || address.username || address.password || address.search || address.hash || address.pathname !== '/') return fail(400, 'Kiln needs an Ollama address without credentials or an API path. Check the address and Test / Refresh again.');
    const running = !address.hostname.includes('down');
    const problem = !running ? 'Ollama is not answering. Start it on this Kiln’s computer and Test / Refresh again.' : address.hostname.includes('wrong') ? 'The service answered, but not with an Ollama model list. Check the address and Test / Refresh again.' : undefined;
    const ids = !problem && !address.hostname.includes('empty') ? ['llama3.2:3b'] : [];
    const next = { baseUrl, defaultBaseUrl: 'http://127.0.0.1:11434', customAddress: method !== 'DELETE', running, hasModels: ids.length > 0, models: ids, ...(problem ? { problem } : {}) };
    ollamaStates.set(endpointId, next);
    return ok(next);
  }
  const custom = customProviders.get(endpointId) ?? [];
  if (url.pathname === '/custom-providers' && method === 'GET') return ok({ providers: custom, supportsModelSettings: true, supportsAdvancedModelSettings: true });
  if (url.pathname === '/custom-providers/discover' && method === 'POST') {
    return String(body.baseUrl).includes('broken')
      ? ok({ modelIds: [], error: 'Spark answered, but not with an OpenAI model list. Check the API path or enter model IDs manually.' })
      : ok({ modelIds: ['deepseek-v4.1-flash'], modelLimits: { 'deepseek-v4.1-flash': { contextWindow: 1048576 } }, modelVision: { 'deepseek-v4.1-flash': { detected: true } } });
  }
  if (url.pathname === '/custom-providers' && method === 'POST' || url.pathname.startsWith('/custom-providers/') && method === 'PUT') {
    const id = method === 'POST' ? `custom-${randomId()}` : url.pathname.split('/').at(-1)!;
    const old = custom.find(provider => provider.id === id);
    const provider: PiCustomProvider = {
      id, name: String(body.name), baseUrl: String(body.baseUrl), modelIds: body.modelIds as string[],
      modelLimits: body.modelLimits as PiCustomProvider['modelLimits'], modelVision: body.modelVision as PiCustomProvider['modelVision'],
      modelAdvanced: modelAdvanced(body.modelAdvanced, body.modelIds as string[]),
      hasApiKey: body.apiKey === undefined ? old?.hasApiKey ?? false : Boolean(body.apiKey),
    };
    customProviders.set(endpointId, [...custom.filter(entry => entry.id !== id), provider]);
    return ok(provider);
  }
  if (url.pathname.startsWith('/custom-providers/') && method === 'DELETE') {
    customProviders.set(endpointId, custom.filter(provider => provider.id !== url.pathname.split('/').at(-1))); return ok({ ok: true });
  }
  if ((url.pathname === '/models' && method === 'GET') || (url.pathname === '/models/refresh' && method === 'POST')) {
    // A provider's models appear once its key is saved, the way Hearth's refresh does it: an
    // unkeyed provider contributes nothing to the picker.
    const keyed = (id: string) => providerCredentials.has(id);
    const providerModels = [
      ...(keyed('openrouter') ? OPENROUTER_MODELS : []),
      ...(keyed('deepinfra') ? DEEPINFRA_MODELS : []),
      ...(keyed('vercel-ai-gateway') ? VERCEL_MODELS : []),
    ];
    const customModels = custom.flatMap(provider => provider.modelIds.map(id => ({
      type: 'chat', id, provider: provider.id, providerName: provider.name, api: 'openai-completions',
      contextWindow: provider.modelLimits?.[id]?.contextWindow ?? 8192,
      maxTokens: Math.min(provider.modelLimits?.[id]?.maxTokens ?? 4096, provider.modelLimits?.[id]?.contextWindow ?? 8192),
      input: (provider.modelVision?.[id]?.override ?? provider.modelVision?.[id]?.detected) ? ['text', 'image'] : ['text'],
      ...customModelOptions(id, provider.modelAdvanced?.[id]),
    })));
    return ok({ models: [...models, ...(ollama?.models ?? []).map(id => ({ type: 'chat', id, name: id, provider: 'ollama', api: 'openai-completions', baseUrl: ollama!.baseUrl + '/v1', contextWindow: 8192, maxTokens: 4096, reasoning: false, input: ['text'], cost: { input: 0, output: 0 } })), ...providerModels, ...customModels], default: { provider: 'faux-hearth', modelId: 'glm-5.3-flash' } });
  }
  if (url.pathname === '/providers' && method === 'GET') {
    return ok({
      providers: [...custom.map(provider => ({ id: provider.id, name: provider.name, credential: provider.hasApiKey ? 'api_key' : null, custom: true })), ...providers.map((provider) => ({
        ...provider,
        credential: providerCredentials.get(provider.id) ?? null,
        ...(provider.signIn
          ? { signIn: { ...provider.signIn, pending: mockLogins.has(provider.id) } }
          : {}),
      }))],
      default: { provider: 'faux-hearth', modelId: 'glm-5.3-flash' },
    });
  }
  // OAuth sign-in, mirroring Hearth: start hands back a device code, poll reports progress,
  // delete cancels. In-memory only, so a reload forgets a flow exactly like a real abandoned one.
  const loginMatch = /^\/providers\/([^/]+)\/login$/.exec(url.pathname);
  if (loginMatch) {
    const providerId = decodeURIComponent(loginMatch[1]);
    if (!providers.some((provider) => provider.id === providerId)) return fail(404, 'unknown provider');
    if (method === 'DELETE') {
      mockLogins.delete(providerId);
      return ok({ ok: true, cancelled: true });
    }
    if (method === 'POST') {
      mockLogins.set(providerId, { polls: 0 });
      return ok({
        status: 'pending',
        events: [
          {
            type: 'device_code',
            userCode: 'MOCK-1234',
            verificationUri: 'https://accounts.x.ai/oauth2/device?user_code=MOCK-1234',
            intervalSeconds: 5,
            expiresInSeconds: 1800,
          },
        ],
      });
    }
    // GET: pending for a couple of polls, then complete — enough to exercise the dialog without a
    // browser, and deterministic so tests aren't flaky.
    const flow = mockLogins.get(providerId);
    if (!flow) return fail(404, 'no login in progress');
    flow.polls += 1;
    if (flow.polls < 2) {
      return ok({
        status: 'pending',
        events: [
          {
            type: 'device_code',
            userCode: 'MOCK-1234',
            verificationUri: 'https://accounts.x.ai/oauth2/device?user_code=MOCK-1234',
          },
        ],
      });
    }
    mockLogins.delete(providerId);
    providerCredentials.set(providerId, 'oauth');
    return ok({
      status: 'complete',
      events: [],
      credential: { type: 'oauth', access: 'mock', refresh: 'mock', expires: Date.now() + 3_600_000 },
    });
  }
  const providerMatch = /^\/providers\/(.+)$/.exec(url.pathname);
  if (providerMatch && (method === 'POST' || method === 'DELETE')) {
    const providerId = decodeURIComponent(providerMatch[1]);
    if (!providers.some((provider) => provider.id === providerId)) return fail(404, 'unknown provider');
    if (method === 'DELETE') {
      mockLogins.delete(providerId);
      providerCredentials.delete(providerId);
      return ok({ ok: true, provider: providerId, credential: null });
    }
    if (body.type !== 'api_key' || typeof body.key !== 'string' || !body.key) {
      return fail(400, 'expected a credential, e.g. { "type": "api_key", "key": "…" }');
    }
    providerCredentials.set(providerId, 'api_key');
    return ok({ ok: true, provider: providerId, credential: 'api_key' });
  }
  if (url.pathname === '/usage' && method === 'GET') {
    return ok({ models: { 'faux-hearth/glm-5.3-flash': { input: 1200, output: 300, cacheRead: 0, cacheWrite: 0, cost: { total: 0.001 } } }, tools: {} });
  }
  if (url.pathname === '/queue' && method === 'GET') {
    return ok({
      revision: Date.now(),
      sessions: conversations
        .filter((conversation) => conversation.inbox.length > 0)
        .map((conversation) => ({
          sessionId: String(conversation.id),
          directory: conversation.cwd,
          model: conversation.model,
          thinkingLevel: conversation.thinkingLevel,
          sendingId: null,
          items: conversation.inbox.map((item) => ({
            id: String(item.id),
            mode: item.mode,
            text: textOf(item.content),
            // Real Hearth returns the content parts and per-item send config alongside the preview.
            content: item.content,
            model: 'model' in item && item.model !== undefined ? item.model : conversation.model,
            thinkingLevel:
              'thinkingLevel' in item && item.thinkingLevel !== undefined
                ? item.thinkingLevel
                : conversation.thinkingLevel,
          })),
        })),
    });
  }
  if (url.pathname === '/directories' && method === 'POST') {
    const parent = String(body.parent); const name = String(body.name);
    const path = `${parent === '/' ? '' : parent}/${name}`;
    if (!mockFolders[parent] || mockFolders[path] || !name || /[\\/]/.test(name)) return fail(400, 'Choose another folder name.');
    mockFolders[parent].push(name); mockFolders[path] = [];
    return ok({ path }, 201);
  }
  if (fixtureParam === 'project-picker' && endpointId === 'pi:tower') {
    if (url.pathname === '/conversations' && method === 'GET') return ok({ conversations: [] });
    if (url.pathname === '/directories' && method === 'GET') return ok({ workspace: '/srv', path: '/srv', directories: [] });
  }
  if (url.pathname === '/directories' && method === 'GET') {
    const path = url.searchParams.get('path') || '/workspace';
    if (!(path in mockFolders)) return { ok: false, status: 400, data: { error: 'not a directory' } };
    return ok({ workspace: '/workspace', path, directories: mockFolders[path].map((name) => ({
      name, path: `${path === '/' ? '' : path}/${name}`, hasChildren: true,
    })) });
  }
  if (url.pathname === '/scheduled-tasks' && method === 'GET') {
    if (fixtureParam === 'empty-schedule') return ok({ timezone: 'UTC', tasks: [] });
    return ok({
      timezone: 'UTC',
      tasks: [
        {
          id: 'task_1',
          name: 'Nightly brief',
          prompt: 'Write the brief',
          enabled: true,
          schedule: { kind: 'daily', time: '09:00' },
          createdAt: Date.now() - 86_400_000,
          lastRunAt: Date.now() - 3_600_000,
          lastStatus: 'ok',
          lastSessionId: 11,
        },
      ],
    });
  }
  const scheduledRun = /^\/scheduled-tasks\/([^/]+)\/run$/.exec(url.pathname);
  if (scheduledRun && method === 'POST') return ok({ status: 'ok', sessionId: 11 });
  const scheduledPatch = /^\/scheduled-tasks\/([^/]+)$/.exec(url.pathname);
  if (scheduledPatch && method === 'PATCH') return ok({ ok: true });
  if (url.pathname === '/approvals' && method === 'GET') {
    return ok({
      approvals: conversations.flatMap((conversation) =>
        conversation.approvals
          .filter((approval) => approval.status === 'pending')
          .map((approval) => ({ ...approval, conversationId: String(conversation.id) }))
      ),
    });
  }
  const rulesRoute = /^\/conversations\/([^/]+)\/permission-rules(?:\/([^/]+))?$/.exec(url.pathname);
  if (rulesRoute && (method === 'GET' || method === 'DELETE')) {
    if (permissionRulesFixture === 'unsupported') return fail(404, 'unsupported');
    const cid = decodeURIComponent(rulesRoute[1]);
    const rules = permissionRules.get(cid) ?? [];
    if (method === 'GET') return ok({ rules });
    permissionRules.set(cid, rulesRoute[2] ? rules.filter((rule) => rule.id !== decodeURIComponent(rulesRoute[2])) : []);
    return ok({ ok: true });
  }
  const previewRoute = /^\/approvals\/([^/]+)\/([^/]+)\/preview$/.exec(url.pathname);
  const mockPreview = (cid: string, key: string) => {
    const conversation = conversationById(cid);
    const approval = conversation?.approvals.find((entry) => entry.key === key && entry.status === 'pending');
    if (!conversation || !approval) return { supported: false, reason: 'Kiln no longer has this pending approval. Cancel and refresh the conversation.' };
    if (permissionRulesFixture === 'nonLinux') return { supported: false, reason: 'Remembered commands currently require a Linux local execution environment. Use Allow once or Deny instead.' };
    const command = body.command ?? approval.arguments.command;
    if (approval.tool !== 'bash' || approval.arguments.command !== 'pwd' || (command !== 'pwd' && command !== 'pwd -P')) return { supported: false, reason: 'Kiln cannot remember this exact command. Scripts, shell syntax and code runners need Allow once or Deny instead.' };
    return { supported: true, reason: 'Exact argv, canonical working directory and executable identity in a clean environment; conversation only. The original command is allowed once separately.', policy: { kind: 'exact-argv-v1' as const, maxTimeoutSeconds: 30 as const, argv: command.split(' '), cwd: conversation.cwd, executable: '/usr/bin/pwd', environment: 'clean-v1' as const } };
  };
  if (previewRoute && method === 'POST') {
    if (permissionRulesFixture === 'unsupported') return fail(404, 'unsupported');
    return ok(mockPreview(decodeURIComponent(previewRoute[1]), decodeURIComponent(previewRoute[2])));
  }
  const approvalReply = /^\/approvals\/([^/]+)\/([^/]+)\/reply$/.exec(url.pathname);
  if (approvalReply && method === 'POST') {
    const conversation = conversationById(decodeURIComponent(approvalReply[1]));
    if (!conversation) return fail(404, 'no such conversation');
    let decision = body.decision;
    if (decision === 'similar') {
      if (permissionRulesFixture === 'unsupported') return fail(404, 'unsupported');
      const cid = String(conversation.id);
      const preview = mockPreview(cid, decodeURIComponent(approvalReply[2]));
      if (!preview.supported || !preview.policy) return fail(400, preview.reason);
      permissionRules.set(cid, [...(permissionRules.get(cid) ?? []), { ...preview.policy, id: `rule-${Date.now()}`, conversationId: cid, createdAt: Date.now() }]);
      decision = 'once';
    }
    if (decision !== 'once' && decision !== 'always' && decision !== 'reject') return fail(400, 'bad decision');
    return replyApprovalMock(conversation, decodeURIComponent(approvalReply[2]), decision)
      ? ok({ ok: true })
      : fail(404, 'no such approval');
  }
  if (url.pathname === '/questions' && method === 'GET') {
    return ok({
      questions: [...asyncQuestionFixture, ...conversations.flatMap((conversation) =>
        conversation.questions
          .filter((question) => question.status === 'pending')
          .map((question) => ({ ...question, conversationId: String(conversation.id) }))
      )],
    });
  }
  const questionReply = /^\/questions\/([^/]+)\/([^/]+)\/(reply|withdraw|resume|context)$/.exec(url.pathname);
  if (questionReply && method === 'POST') {
    const asyncQuestion = asyncQuestionFixture.find((item) => item.conversationId === decodeURIComponent(questionReply[1]) && item.key === decodeURIComponent(questionReply[2]));
    if (asyncQuestion) {
      const receiptKey = JSON.stringify([asyncQuestion.conversationId, asyncQuestion.key, body.requestId]);
      const payload = JSON.stringify([questionReply[3], body.revision, body.answer]);
      const old = questionMutationReceipts.get(receiptKey);
      if (old) return old.payload === payload ? ok(old.result) : fail(409, 'This request was already used with different text.');
      if (questionReply[3] !== 'context' && body.revision !== asyncQuestion.revision) return fail(409, 'Question changed; refresh it before answering.');
      const action = questionReply[3];
      if (action === 'context') {
        if (asyncQuestion.status !== 'answered' || asyncQuestion.replyTo) return fail(409, 'Answer the original question first.');
        asyncQuestionFixture.push({ ...asyncQuestion, key: 'context:' + JSON.stringify([asyncQuestion.key, body.requestId]), replyTo: asyncQuestion.key, contextSequence: asyncQuestionFixture.filter(item => item.replyTo === asyncQuestion.key).length + 1, revision: 1,
          answer: String(body.answer), receipt: { requestId: String(body.requestId), revision: Number(body.revision), answer: String(body.answer), at: Date.now() },
          createdAt: Date.now(), delivery: { requestId: String(body.requestId), status: 'held', holdReason: 'The task was stopped. Open its source chat to decide how to continue.' } });
      } else if (action === 'withdraw') {
        if (asyncQuestion.status !== 'pending') return fail(409, 'Sent answers cannot be withdrawn.');
        asyncQuestion.status = 'withdrawn';
      } else if (action === 'resume') asyncQuestion.delivery = { requestId: String(body.requestId), status: 'admitted' };
      else {
        if (asyncQuestion.status !== 'pending') return fail(409, 'This question was already answered.');
        asyncQuestion.status = 'answered'; asyncQuestion.delivery = { requestId: String(body.requestId), status: 'held', holdReason: 'The task was stopped. Open its source chat to decide how to continue.' }; asyncQuestion.answer = String(body.answer);
        asyncQuestion.receipt = { requestId: String(body.requestId), answer: asyncQuestion.answer, revision: Number(body.revision), at: Date.now() };
      }
      asyncQuestion.revision!++;
      const result = structuredClone({ ok: true, question: asyncQuestion });
      questionMutationReceipts.set(receiptKey, { payload, result });
      return ok(result);
    }
    const conversation = conversationById(decodeURIComponent(questionReply[1]));
    if (!conversation) return fail(404, 'no such conversation');
    const answer = body.answer;
    if (answer !== null && typeof answer !== 'string') return fail(400, 'answer must be a string or null');
    return replyQuestionMock(conversation, decodeURIComponent(questionReply[2]), answer)
      ? ok({ ok: true })
      : fail(404, 'no such question');
  }
  // The agent directory (`GET /directory`): the registry merged with live status, the way Hearth
  // serves it. One pinned peer, one busy, one waiting — enough for the view and its e2e.
  if (url.pathname === '/directory' && method === 'GET') {
    // The registry as it actually stands, plus the fixtures a host would have registered when they
    // were spawned — the same map the promote route writes into, so a promotion shows up here.
    const pinned = new Map([
      [11, { name: 'Archivist', pinned: true }],
      [15, { name: 'Reviewer', pinned: false }],
      [13, { name: 'Cartographer', pinned: false }],
    ]);
    const agents = [...pinned.entries()].flatMap(([id, seed]) => {
      const conversation = conversationById(String(id));
      if (!conversation) return [];
      const summary = summaryOf(conversation);
      return [{ ...seed, ...summary, host: 'local', kind: conversation.kind ?? 'peer' }];
    });
    const registered = [...agentNames.entries()].flatMap(([name, id]) => {
      if (pinned.has(id)) return [];
      const conversation = conversationById(String(id));
      if (!conversation) return [];
      const summary = summaryOf(conversation);
      return [
        {
          name,
          ...summary,
          host: 'local',
          pinned: false,
          kind: conversation.kind,
          createdAt: Date.now() - 600_000,
        },
      ];
    });
    return ok({ agents: [...agents, ...registered] });
  }
  if (url.pathname === '/conversations' && method === 'GET') {
    return ok({ conversations: conversations.filter((item) => fixtureParam !== 'async-questions' || item.id !== 81).map(summaryOf) });
  }
  if (url.pathname === '/conversations' && method === 'POST') {
    if (slowCreateFixture) await waitForCreateRelease();
    const cwd = typeof body.cwd === 'string' ? body.cwd : '/workspace/hearth';
    if (failCreateFixture && createAttempts++ === 0) return fail(400, `folder does not exist: ${cwd}`);
    const model = (body.model as { provider?: string; modelId?: string } | undefined) ?? undefined;
    const conversation = makeConversation({
      // Above every fixture id. The sequence counted *calls* to makeConversation, while fixtures
      // hand out their own ids, so a created conversation could land on an existing one and every
      // read would find the fixture instead — a "new agent" that opened someone else's chat.
      id: Math.max(9, ...conversations.map((entry) => entry.id)) + 1,
      cwd,
      title: typeof body.title === 'string' ? body.title : undefined,
      ...(model?.provider && model?.modelId ? { model: { provider: model.provider, modelId: model.modelId } } : {}),
    });
    conversations.push(conversation);
    autoRegister(conversation);
    if (dropCreateFixture) {
      // The conversation is real; the client simply never heard so. Retrying must not create a
      // second one, which is why the retry re-asks for the same request id.
      return {
        ok: false,
        status: 0,
        data: {
          error: 'Ember lost its connection to ember-harness (mock) partway through. Nothing was answered — try that again.',
        },
      };
    }
    return ok(summaryOf(conversation), 201);
  }

  const conversationMatch = /^\/conversations\/([^/]+)(?:\/(.*))?$/.exec(url.pathname);
  if (!conversationMatch) return fail(404, 'not found');
  const conversation = conversationById(decodeURIComponent(conversationMatch[1]));
  if (!conversation) return fail(404, 'no such conversation');
  const action = conversationMatch[2] ?? '';

  if (!action && method === 'GET') return ok(snapshotOf(conversation));
  if (action === 'entries' && method === 'GET') {
    const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 50, 1), 500);
    // Both filters the client sends are honoured here. `since` asks for the entries *newer* than an
    // id (the incremental append read); `cursor` asks for the page *older* than the one already
    // held (the full-history walk). The route serves newest-first, `limit`-bounded, either way.
    //
    // Honouring the cursor is what makes this mock usable: it used to ignore it and always answer
    // with `next: null`, so every walk was handed the same first page for ever and the transcript
    // rendered one conversation's entries hundreds of times.
    const rawSince = url.searchParams.get('since');
    const since = rawSince === null ? undefined : Number(rawSince);
    let before = cursorBeforeOf(url.searchParams.get('cursor'));
    if (fixtureParam === 'annotation-unloaded' && conversation.id === 10 && since === undefined && limit === 100) {
      if (before === undefined) annotationFullHistoryWalks += 1;
      else if (annotationFullHistoryWalks === 1) before = undefined; // Deliberately repeating initial page: incomplete history.
    }
    let pool = conversation.entries;
    if (since !== undefined && Number.isFinite(since)) pool = pool.filter((entry) => entry.id > since);
    if (before !== undefined) pool = pool.filter((entry) => entry.id < before);
    const page = pool.slice(-limit).reverse();
    const body: Record<string, unknown> = { entries: page };
    // `next` appears only when older entries actually remain: a host that always sets it leaves the
    // client paging to its cap, and one that sets it without more to give makes the client's own
    // "no new entries" guard the only thing standing between it and a duplicated transcript.
    const oldest = page[page.length - 1];
    if (oldest !== undefined && pool.length > page.length) body.next = { before: oldest.id };
    // Hearth returns the conversation's documents alongside the page, and the client asks for them
    // with `docs=1` precisely so a tail read can see `pi.live` — the reasoning and text being
    // written right now. Omitting them here made the mock disagree with Hearth's contract, so every
    // tail in dev and in the pi e2e suite looked like an older Hearth with no in-flight generation.
    if (url.searchParams.get('docs') === '1') body.docs = docsOf(conversation);
    return ok(body);
  }
  if (!action && method === 'PATCH') {
    if (body.title !== undefined && body.title !== null) conversation.title = String(body.title);
    if (body.archived !== undefined) {
      if (body.archived === null) delete conversation.archived;
      else conversation.archived = Number(body.archived);
    }
    emit(conversation.id, 'run_end');
    return ok(summaryOf(conversation));
  }
  if (action === 'submit' && method === 'POST') {
    const requestKey = conversation.id + ':' + String(body.requestId ?? '');
    const acknowledge = (receipt: unknown) => { if (body.requestId) mockRequestReceipts.set(requestKey, receipt); return ok(receipt, 201); };
    if (body.requestId && mockRequestReceipts.has(requestKey)) return ok(mockRequestReceipts.get(requestKey), 201);
    if (failSubmitFixture) return fail(502, 'Hearth is unreachable (mock)');
    if (slowSubmitFixture) await new Promise((resolve) => window.setTimeout(resolve, SLOW_SUBMIT_MS));
    if (body.type === 'write') {
      const entry = (body.entry as { kind?: string; data?: unknown }) ?? {};
      conversation.entries.push({
        id: nextEntryId(),
        kind: typeof entry.kind === 'string' ? entry.kind : 'pi.write',
      });
      return ok({ submissionId: nextSubmissionId(), status: 'placed', mode: 'write' }, 201);
    }
    const raw = body.content;
    if (typeof raw === 'string' ? !raw.trim() : !Array.isArray(raw) || raw.length === 0) {
      return fail(400, 'content is required');
    }
    if (Array.isArray(raw)) {
      // Mirror Hearth's gate: only the parts a human turn can carry.
      const bad = raw.find(
        (part) =>
          !part ||
          typeof part !== 'object' ||
          ((part as { type?: unknown }).type !== 'text' && (part as { type?: unknown }).type !== 'image')
      );
      if (bad) return fail(400, `unsupported content part: ${String((bad as { type?: unknown }).type)}`);
    }
    const content = raw as MockContent;
    const whenBusy = body.whenBusy;
    const rawModel = body.model as { provider?: string; modelId?: string } | null | undefined;
    const hasModel = rawModel !== undefined;
    const hasThinking = body.thinkingLevel !== undefined;
    const configured = hasModel || hasThinking;
    const itemConfig = {
      ...(hasModel
        ? {
            model:
              rawModel && rawModel.provider && rawModel.modelId
                ? { provider: rawModel.provider, modelId: rawModel.modelId }
                : null,
          }
        : {}),
      ...(hasThinking
        ? { thinkingLevel: body.thinkingLevel === null ? null : String(body.thinkingLevel) }
        : {}),
    };
    if ((conversation.busy || (staleBusyFixture && whenBusy === 'followUp')) && whenBusy === 'followUp') {
      conversation.inbox.push({ id: nextSubmissionId(), mode: 'followUp', content, ...itemConfig });
      emit(conversation.id, 'submission');
      emit(conversation.id, 'inbox_update');
      // Hearth admits a queued submission with `status: "queued"` and names the queue in `mode`,
      // so the client can tell a steer from a follow-up; mirror that exactly.
      return acknowledge({
        submissionId: conversation.inbox[conversation.inbox.length - 1].id,
        status: 'queued',
        mode: 'followUp',
        ...(configured ? { configured: true } : {}),
      });
    }
    if (conversation.busy && whenBusy === 'steer') {
      // pi-durable tags a steer in the inbox and places it at the next boundary — it is not a
      // parked follow-up. Keep it in the inbox so `/queue` reports it like real Hearth does (and a
      // client that forgets to filter steers shows the bug).
      conversation.inbox.push({ id: nextSubmissionId(), mode: 'steer', content, ...itemConfig });
      emit(conversation.id, 'submission');
      emit(conversation.id, 'inbox_update');
      return acknowledge({
        submissionId: conversation.inbox[conversation.inbox.length - 1].id,
        status: 'queued',
        mode: 'steer',
        ...(configured ? { configured: true } : {}),
      });
    }
    if (conversation.busy) {
      conversation.inbox.push({ id: nextSubmissionId(), mode: 'followUp', content, ...itemConfig });
      emit(conversation.id, 'inbox_update');
      return acknowledge({
        submissionId: conversation.inbox[conversation.inbox.length - 1].id,
        status: 'queued',
        mode: 'followUp',
        ...(configured ? { configured: true } : {}),
      });
    }
    if (itemConfig.model) conversation.model = itemConfig.model;
    if (itemConfig.thinkingLevel !== undefined) {
      conversation.thinkingLevel = itemConfig.thinkingLevel === null ? undefined : itemConfig.thinkingLevel;
    }
    const submissionId = startRun(conversation, content);
    const receipt = {
      submissionId,
      entry: mockSubmissionEntries.get(submissionId)?.entry,
      status: 'placed',
      mode: whenBusy === 'steer' ? 'steer' : 'followUp',
      ...(configured ? { configured: true } : {}),
    };
    if (body.requestId) mockRequestReceipts.set(requestKey, receipt);
    if (new URLSearchParams(window.location.search).has('unrecognizedSubmit')) return ok({ status: 'unknown' }, 201);
    return ok(receipt, 201);
  }
  if (action === 'processes/stop' && method === 'POST') {
    const pids = Array.isArray(body.pids) ? body.pids.filter((pid): pid is number => typeof pid === 'number') : [];
    const force = body.force === true;
    processStopCalls.push({ conversationId: conversation.id, pids, force });
    if (hideStopFailure && conversation.id === 10) return fail(503, 'mock: the host did not answer');
    const live = conversation.processes ?? [];
    const known = new Set(live.map((entry) => entry.pid));
    // `force` ends what it names. A polite stop is the host's SIGTERM: a program listed here is
    // normally gone by the time the answer is written, and only `?processStopRefused` says it is not
    // — that is the state the two-step question exists for.
    const results = pids.map((pid) => ({
      pid,
      outcome: !known.has(pid) ? 'gone' as const : force || !processStopRefused ? 'stopped' as const : 'refused' as const,
    }));
    if (force || !processStopRefused) conversation.processes = live.filter((entry) => !pids.includes(entry.pid));
    emit(conversation.id, 'run_end');
    return ok({ results, processes: conversation.processes ?? [] });
  }
  if (action === 'abort' && method === 'POST') {
    conversation.timers.forEach((timer) => window.clearTimeout(timer));
    conversation.timers = [];
    conversation.busy = false;
    conversation.parked = undefined;
    // Hearth does not throw the queue away: it withdraws every queued input and re-parks it in the
    // same mode, then reports what it kept (`parking.ts`). Re-parking means fresh ids, which is what
    // makes a client holding the old rows' ids look broken until it re-reads the queue.
    const kept = conversation.inbox.map((item) => ({ ...item, id: nextSubmissionId() }));
    conversation.inbox = kept;
    emit(conversation.id, 'inbox_update');
    // A stop cuts a running step short: Hearth commits an aborted tool-result, and the
    // transcript renders it as `[step interrupted]` rather than a red error.
    if (conversation.runningTool) {
      const { callId, tool } = conversation.runningTool;
      conversation.runningTool = undefined;
      conversation.entries.push({
        id: nextEntryId(),
        kind: 'pi.tool-result',
        model: [
          {
            role: 'toolResult',
            toolCallId: callId,
            toolName: tool,
            content: [{ type: 'text', text: `<harness>\n[error] Tool ${tool} was aborted\n</harness>` }],
            isError: true,
            timestamp: Date.now(),
          },
        ],
      });
      emit(conversation.id, 'message_end');
    }
    emit(conversation.id, 'run_end');
    if (body.continueQueue === true && kept.length && conversation.kind !== 'worker') {
      const next = conversation.inbox.shift()!;
      if (next.model) conversation.model = next.model;
      if (next.thinkingLevel !== undefined) {
        conversation.thinkingLevel = next.thinkingLevel === null ? undefined : next.thinkingLevel;
      }
      startRun(conversation, next.content, next.id);
    }
    return ok({
      ok: true,
      ...(body.continueQueue === true && kept.length && conversation.kind !== 'worker' ? { continuing: true } : {}),
      ...(kept.length > 0
        ? { parked: kept.length, parkedText: kept.map((item) => textOf(item.content).slice(0, 80)) }
        : {}),
    });
  }
  if (action.startsWith('compact/') && method === 'GET') {
    if (compactNoopFixture) return ok({ status: 'nothing' });
    return ok({ status: conversation.compacting ? 'running' : 'landed' });
  }
  if (action === 'compact' && method === 'POST') {
    contextCompactionCalls.push(conversation.id);
    // `?compactNoop` is what Hearth does when the transcript already fits the kept window: it answers
    // 202 with a task id and then posts no summary, no flag and no event. The client has to notice
    // the silence and say so (`npm run dev:web` → "Nothing to compact").
    if (compactNoopFixture) return ok({ taskId: nextEntryId() }, 202);
    // A manual compaction runs as a task and places its summary at the next boundary; while it is
    // in flight the conversation summary reports `compacting` (mirrors Hearth's pi.live.compactions).
    conversation.compacting = true;
    emit(conversation.id, 'compaction_start');
    schedule(conversation, 1_500, () => {
      conversation.compacting = false;
      const entryId = nextEntryId();
      conversation.entries.push({ id: entryId, kind: 'pi.compaction' });
      conversation.contextCompaction = { entryId, reason: 'manual' };
      if (conversation.currentContextTokens !== undefined) {
        conversation.currentContextTokens = 20_000;
        conversation.currentContextEpoch = 'compact-' + nextEntryId();
      }
      emit(conversation.id, 'compaction_end');
    });
    return ok({ taskId: nextEntryId() }, 202);
  }
  if (action === 'queue/order' && method === 'PUT') {
    const ids = Array.isArray(body.itemIds) ? body.itemIds.map((value) => String(value)) : [];
    const byId = new Map(conversation.inbox.map((item) => [String(item.id), item]));
    if (ids.length !== conversation.inbox.length || ids.some((id) => !byId.has(id))) {
      return fail(400, 'itemIds must list every queued message');
    }
    // Re-submitting assigns fresh ids in the new order, so mimic that (the client reloads /queue).
    const replacements: Record<string, string> = {};
    conversation.inbox = ids.map((id) => {
      const nextId = nextSubmissionId(); replacements[id] = String(nextId);
      return { ...(byId.get(id) as { mode: 'steer' | 'followUp'; content: string }), id: nextId };
    });
    emit(conversation.id, 'submission');
    emit(conversation.id, 'inbox_update');
    return ok({ ok: true, replacements });
  }
  if (action === 'fork' && method === 'POST') {
    const fork = makeConversation({
      cwd: conversation.cwd,
      title: conversation.title ? `${conversation.title} (fork)` : undefined,
      model: conversation.model,
      thinkingLevel: conversation.thinkingLevel,
      entries: conversation.entries.map((entry) => ({ ...entry })),
    });
    conversations.push(fork);
    return ok(summaryOf(fork), 201);
  }
  if (action === 'btw' && method === 'POST') {
    const question = typeof body.question === 'string' ? body.question.trim() : '';
    if (!question) return fail(400, 'question is required');
    const existingAsides = conversations.filter(
      (c) => c.lead?.conversationId === conversation.id && c.title?.startsWith('Aside #')
    ).length;
    const worker = makeConversation({
      cwd: conversation.cwd,
      title: `Aside #${existingAsides + 1}`,
      model: conversation.model,
      thinkingLevel: conversation.thinkingLevel,
      kind: 'worker',
      lead: { conversationId: conversation.id, host: 'local' },
      delegates: false,
      entries: conversation.entries.map((entry) => ({ ...entry })),
    });
    conversations.push(worker);
    worker.entries.push({
      id: nextEntryId(),
      kind: 'pi.user',
      model: [userMessage(question)],
    });
    worker.busy = true;
    emit(worker.id, 'run_start');
    schedule(worker, 400, () => {
      const answer = `Answered side question: ${question}`;
      worker.entries.push({
        id: nextEntryId(),
        kind: 'pi.assistant',
        model: [assistantMessage(text(answer), 'stop')],
      });
      worker.busy = false;
      emit(worker.id, 'run_end');
      // Wake the leader with the side-question report card.
      conversation.entries.push({
        id: nextEntryId(),
        kind: 'pi.user',
        model: [
          userMessage(
            `[crew] Side question:\nYou asked: "${question.slice(0, 300)}"\n${worker.title} (reported): ${answer} (conversation ${worker.id})`
          ),
        ],
      });
      emit(conversation.id, 'run_end');
    });
    return ok(summaryOf(worker), 201);
  }
  if (action === 'promote' && method === 'POST') {
    // Human promotion (§4): fork the idle worker into a named, ownerless peer, keep `lead` as
    // history, register the name locally, and link the worker to the fork.
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) return fail(400, 'name is required');
    if (conversation.kind !== 'worker') return fail(400, 'only a worker can be promoted');
    if (conversation.busy) return fail(409, 'the worker is busy — wait or stop it first');
    if (agentNames.has(name)) return fail(400, `the name "${name}" is already registered on this host`);
    const peer = makeConversation({
      cwd: conversation.cwd,
      title: name,
      model: conversation.model,
      thinkingLevel: conversation.thinkingLevel,
      kind: 'peer',
      ...(conversation.lead ? { lead: conversation.lead } : {}),
      delegates: true,
      entries: conversation.entries.map((entry) => ({ ...entry })),
    });
    conversations.push(peer);
    agentNames.set(name, peer.id);
    conversation.promotedTo = peer.id;
    emit(conversation.id, 'run_end');
    emit(peer.id, 'run_end');
    return ok(summaryOf(peer), 201);
  }
  if (action === 'reset' && method === 'POST') {
    const handoff = typeof body.handoff === 'string' ? body.handoff : undefined;
    conversation.entries.push({ id: nextEntryId(), kind: 'pi.reset' });
    if (handoff) conversation.entries.push({ id: nextEntryId(), kind: 'pi.system', model: [userMessage(handoff)] });
    emit(conversation.id, 'run_end');
    return ok({ ok: true });
  }
  if (action === 'configure' && method === 'POST') {
    const model = body.model as { provider?: string; modelId?: string } | undefined;
    if (model?.provider && model?.modelId) conversation.model = { provider: model.provider, modelId: model.modelId };
    if (body.thinkingLevel !== undefined) {
      conversation.thinkingLevel = body.thinkingLevel === null ? undefined : String(body.thinkingLevel);
    }
    if (typeof body.cwd === 'string') conversation.cwd = body.cwd;
    emit(conversation.id, 'submission');
    return ok({ ok: true });
  }
  if (action === 'auto-accept' && (method === 'PUT' || method === 'POST')) {
    conversation.autoAccept.enabled = body.enabled === true;
    emit(conversation.id, 'submission');
    return ok({ ok: true });
  }
  const receiptMatch = /^submissions\/(\d+)$/.exec(action);
  if (receiptMatch && method === 'GET') {
    const id = Number(receiptMatch[1]);
    const record = mockSubmissionEntries.get(id);
    if (record?.conversationId === conversation.id) return ok({ submissionId: id, entry: record.entry, status: 'placed', mode: 'followUp' });
    if (conversation.inbox.some((item) => item.id === id)) return ok({ submissionId: id, status: 'queued', mode: 'followUp' });
    return ok({ submissionId: id, status: 'unanswered', mode: 'followUp' });
  }
  const submissionMatch = /^submissions\/(\d+)\/abort$/.exec(action);
  if (submissionMatch && method === 'POST') {
    conversation.inbox = conversation.inbox.filter((item) => String(item.id) !== submissionMatch[1]);
    emit(conversation.id, 'submission');
    return ok({ ok: true });
  }
  if (
    fixtureParam !== 'doc-exploration-legacy' &&
    (conversation.id === 10 || (fixtureParam === 'doc-exploration' && conversation.id === 24)) &&
    (action === 'documents/resolve' || action === 'documents/read') &&
    method === 'POST'
  ) {
    const decodeSafeVirtualPath = (rawPath: string): string | null => {
      if (rawPath.includes('\\') || rawPath.includes('?')) return null;
      if (/%(?:2f|5c|0[0-9a-f]|1[0-9a-f]|7f)/i.test(rawPath)) return null;
      const rawSegments = rawPath.split('/');
      for (const seg of rawSegments) {
        if (seg === '.' || seg === '..') return null;
      }
      let decoded: string;
      try {
        decoded = decodeURIComponent(rawPath);
      } catch {
        return null;
      }
      if (decoded.includes('\\') || decoded.includes('?')) return null;
      for (let i = 0; i < decoded.length; i += 1) {
        const code = decoded.charCodeAt(i);
        if (code < 0x20 || code === 0x7f) return null;
      }
      if (decoded.split('/').some((seg) => seg === '.' || seg === '..')) return null;
      return decoded;
    };

    const parseVirtualCandidate = (raw: string): string | null => {
      const trimmed = raw.trim();
      if (!trimmed) return null;
      if (/^file:/i.test(trimmed)) {
        if (!/^file:\/\//i.test(trimmed)) return null;
        const afterScheme = trimmed.slice(7);
        const hashIdx = afterScheme.indexOf('#');
        const beforeHash = hashIdx >= 0 ? afterScheme.slice(0, hashIdx) : afterScheme;
        if (beforeHash.includes('?') || beforeHash.includes('\\')) return null;
        const slashIdx = beforeHash.indexOf('/');
        if (slashIdx === -1) return null;
        const authority = beforeHash.slice(0, slashIdx);
        if (authority.includes('@')) return null;
        if (authority !== '' && authority.toLowerCase() !== 'localhost') return null;
        const rawPath = beforeHash.slice(slashIdx);
        if (!rawPath.startsWith('/') || rawPath.startsWith('//')) return null;
        return decodeSafeVirtualPath(rawPath);
      }
      const noHash = trimmed.replace(/#[^#]*$/, '');
      const normalizedPrefix = noHash.startsWith('./') ? noHash.slice(2) : noHash;
      return decodeSafeVirtualPath(normalizedPrefix);
    };

    const resolveVirtualDoc = (raw: string, basePath?: string): { resolvedPath: string; kind: 'markdown' | 'html'; content: string } | null => {
      const clean = parseVirtualCandidate(raw);
      if (!clean) return null;
      const stripFrag = clean.replace(/^\.\//, '');
      const baseDir = basePath ? basePath.slice(0, basePath.lastIndexOf('/')) : '/workspace/habit';
      const normRel = stripFrag.startsWith('/')
        ? stripFrag.replace(/\/+/g, '/')
        : basePath
          ? `${baseDir}/${stripFrag}`.replace(/\/+/g, '/')
          : `/workspace/habit/${stripFrag}`.replace(/\/+/g, '/');
      // Reject traversal above workspace or secret segments
      if (normRel.includes('..') || normRel.includes('.env') || !normRel.startsWith('/workspace/habit/')) {
        return null;
      }
      if (stripFrag === 'dup.md') return null;
      if (mockDeletedDocs.has(normRel)) return null;
      const entry = mockDocs[normRel] ?? (stripFrag === 'plan.md' ? mockDocs['/workspace/habit/docs/plan.md'] : stripFrag === 'architecture.md' ? mockDocs['/workspace/habit/docs/architecture.md'] : stripFrag === 'report.html' ? mockDocs['/workspace/habit/docs/report.html'] : undefined);
      if (!entry) return null;
      const resolvedPath = Object.entries(mockDocs).find(([, v]) => v === entry)?.[0] ?? normRel;
      return { resolvedPath, kind: entry.kind, content: entry.content };
    };

    if (action === 'documents/resolve') {
      const candidates = Array.isArray(body.candidates) ? body.candidates : [];
      if (candidates.length > 64) return fail(400, 'too many candidates');
      const basePath = typeof body.basePath === 'string' ? body.basePath : undefined;
      const resolved = candidates
        .filter((c): c is string => typeof c === 'string')
        .map((candidate) => {
          const hit = resolveVirtualDoc(candidate, basePath);
          return hit
            ? {
                candidate,
                resolvedPath: hit.resolvedPath,
                kind: hit.kind,
                size: hit.content.length,
                mtimeMs: 1700000000000,
              }
            : null;
        })
        .filter((item): item is NonNullable<typeof item> => item !== null);
      return ok({ resolved });
    }

    if (action === 'documents/read') {
      const pathArg = typeof body.path === 'string' ? body.path : '';
      const basePath = typeof body.basePath === 'string' ? body.basePath : undefined;
      if (pathArg.includes('..') || pathArg.includes('.env')) {
        return fail(403, 'Kiln refused access outside this conversation folders.');
      }
      const hit = resolveVirtualDoc(pathArg, basePath);
      if (!hit) {
        return fail(404, 'This document could not be found or read.');
      }
      return ok({
        path: hit.resolvedPath,
        kind: hit.kind,
        content: hit.content,
        size: hit.content.length,
        mtimeMs: 1700000000000,
      });
    }
  }
  return fail(404, 'not found');
};

const models = [
  {
    id: 'glm-5.3-flash',
    name: 'GLM-5.3 Flash',
    provider: 'faux-hearth',
    type: 'chat',
    reasoning: true,
    input: ['text'],
    cost: { input: 0.15, output: 0.5 },
    contextWindow: 1_000_000,
    maxTokens: 131_072,
    thinkingLevelMap: { low: 'low', high: 'high' },
  },
  {
    id: 'deepseek-v4.1-flash',
    name: 'DeepSeek V4.1 Flash',
    provider: 'faux-hearth',
    type: 'chat',
    reasoning: true,
    input: ['text', 'image'],
    cost: { input: 0.15, output: 0.6 },
    contextWindow: 1_000_000,
    maxTokens: 384_000,
    thinkingLevelMap: { low: 'low', high: 'high', max: 'max' },
  },
];

/**
 * What each keyed provider contributes to `/models`. Ids are the providers' own routes (the wire
 * format documented in docs/usage.md); costs are per million tokens, as Hearth reports them.
 */
const OPENROUTER_MODELS = [
  {
    id: 'anthropic/claude-sonnet-5.5',
    name: 'Claude Sonnet 5.5',
    provider: 'openrouter',
    type: 'chat',
    reasoning: true,
    input: ['text', 'image'],
    cost: { input: 2, output: 10 },
    contextWindow: 1_000_000,
    maxTokens: 64_000,
  },
];
const DEEPINFRA_MODELS = [
  {
    id: 'Qwen/Qwen3-32B',
    name: 'Qwen3-32B',
    provider: 'deepinfra',
    type: 'chat',
    reasoning: true,
    input: ['text'],
    cost: { input: 0.08, output: 0.28 },
    contextWindow: 40_960,
    maxTokens: 40_960,
  },
  {
    id: 'anthropic/claude-opus-4-7',
    name: 'claude-opus-4-7',
    provider: 'deepinfra',
    type: 'chat',
    reasoning: true,
    input: ['text', 'image'],
    cost: { input: 5, output: 25 },
    contextWindow: 1_000_000,
    maxTokens: 1_000_000,
  },
];

const VERCEL_MODELS = [
  { id: 'zai/glm-5.3', name: 'GLM 5.3' },
  { id: 'zai/glm-5.3-flash', name: 'GLM 5.3 Flash' },
  { id: 'moonshotai/kimi-k3', name: 'Kimi K3' },
  { id: 'moonshotai/kimi-k3.1-pro', name: 'Kimi K3.1 Pro' },
  { id: 'deepseek/deepseek-v4.1-flash-1017', name: 'DeepSeek V4.1 Flash 1017' },
  { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash 1214' },
  { id: 'amazon/ergo-1.0', name: 'Ergo 1.0' },
  { id: 'moonshotai/kimi-k3-fast', name: 'Kimi K3 Fast' },
].map(model => ({ ...model, provider: 'vercel-ai-gateway', type: 'chat' }));

// The providers the mock host reports on `/providers`; a credential map backs set/remove.
const providers = [
  { id: 'faux-hearth', name: 'Faux Harness', signIn: null },
  { id: 'opencode', name: 'OpenCode Zen', signIn: null },
  { id: 'deepseek', name: 'DeepSeek', signIn: null },
  // Both are key-only in Hearth: pi-ai ships the OpenRouter catalogue, and DeepInfra is registered
  // by Hearth itself. The mock mirrors the real rows so a saved key can be seen reaching the picker.
  { id: 'openrouter', name: 'OpenRouter', signIn: null },
  { id: 'deepinfra', name: 'DeepInfra', signIn: null },
  { id: 'vercel-ai-gateway', name: 'Vercel AI Gateway', signIn: null },
  {
    id: 'xai',
    name: 'xAI',
    signIn: { label: 'Sign in with SuperGrok or X Premium' },
  },
];
const ollamaStates = new Map<string, { baseUrl: string; defaultBaseUrl: string; customAddress: boolean; running: boolean; hasModels: boolean; models: string[]; problem?: string }>();
const customProviders = new Map<string, PiCustomProvider[]>();
const providerCredentials = new Map<string, 'api_key' | 'oauth'>(new URLSearchParams(window.location.search).has('noProviders') ? [] : [['faux-hearth', 'api_key']]);
/** In-flight mock sign-ins, keyed by provider id. */
const mockLogins = new Map<string, { polls: number }>();

const mockFolders: Record<string, string[]> = {
      '/': ['workspace', 'Users'],
      '/workspace': ['habit', 'channels', 'ember'],
      '/workspace/habit': ['src', 'docs'],
      '/workspace/habit/src': [], '/workspace/habit/docs': [],
      '/workspace/channels': [], '/workspace/ember': [],
      '/Users': ['alex'], '/Users/alex': ['Work'],
      '/Users/alex/Work': ['Website', 'Research'],
      '/Users/alex/Work/Website': [], '/Users/alex/Work/Research': [],
    };

// The search-first picker needs enough known locations to exercise independent lists and
// duplicate names outside the suggested workspace. Keep this world opt-in for browser tests.
if (fixtureParam === 'project-picker') {
  const paths = ['/workspace/atlas', '/Volumes/Studio/atlas', '/Users/alex/Experiments/atlas',
    '/workspace/garden', '/Users/alex/Documents/notes', '/workspace/sandbox',
    '/Volumes/Studio/kinetic', '/Users/alex/Experiments/weather', '/workspace/harbor',
    '/Users/alex/recipes', '/Volumes/Backup/atlas', '/workspace/beacon'];
  conversations.splice(0);
  paths.forEach((cwd, index) => {
    // Frequent order is the reverse of Recent, so a shared sort cannot pass by accident.
    for (let chat = 0; chat < Math.max(1, 3 - index); chat++) {
      conversations.push(makeConversation({ cwd, title: 'Picker ' + (index + 1) + ' chat ' + (chat + 1),
        createdAt: minutes((12 - index) * 60 + chat),
        entries: [{ id: 1, kind: 'pi.user', model: [userMessage('Project history', minutes((12 - index) * 60 + chat))] }],
      }));
    }
    let current = cwd;
    while (current !== '/') {
      const slash = current.lastIndexOf('/');
      const parent = current.slice(0, slash) || '/';
      const name = current.slice(slash + 1);
      mockFolders[current] ??= [];
      mockFolders[parent] ??= [];
      if (!mockFolders[parent].includes(name)) mockFolders[parent].push(name);
      current = parent;
    }
  });
  conversations.push(makeConversation({ cwd: '/workspace/unknown-start', title: 'Old host known project',
    entries: [{ id: 1, kind: 'pi.user', model: [userMessage('Updated now, but creation time unknown')] }],
  }));
  mockFolders['/workspace/unknown-start'] = [];
  mockFolders['/workspace'].push('unknown-start');
  conversations.push(makeConversation({ cwd: '/workspace/worker-only', kind: 'worker',
    lead: { conversationId: conversations[0].id, host: 'local' }, createdAt: Date.now() }));
  conversations.push(makeConversation({ cwd: '/workspace/hidden-only', archived: Date.now(), createdAt: Date.now() }));
}

// ---- Bridge ---------------------------------------------------------------------------

/**
 * Read state survives a page reload, like the real thing (it lives in Ember's settings file).
 * Read marks, notification policy, defaults and appearance are kept within the browser context. localStorage rather than sessionStorage, because "relaunch and
 * the dot is still gone" is exactly what the read-state tests check.
 */
const READ_STATE_KEY = 'ember-pi-read-state';
/**
 * Notes are the one piece of settings a browser test needs to survive a reload — an edit that is
 * persisted and then lost by a reload is exactly the bug worth catching. Kept beside the read state
 * so a reload behaves like a relaunch without letting any other fixture leak between runs.
 */
const NOTES_KEY = 'ember-pi-notes';

const storedReadState = (): Partial<Pick<EmberSettings, 'readMarks' | 'readSince' | 'mutedSessions' | 'instanceDefaults' | 'onboardingDismissedAt' | 'updateCheckConsent' | 'delegatorModels' | 'avatarOverrides' | 'avatarAssignments' | 'theme' | 'blobStyle' | 'conversationFontSize'>> => {
  try {
    return JSON.parse(window.localStorage.getItem(READ_STATE_KEY) ?? 'null') ?? {};
  } catch {
    return {};
  }
};

const storedRead = storedReadState();
const storedNotes = (() => {
  try {
    return JSON.parse(window.localStorage.getItem(NOTES_KEY) ?? '{}') as EmberSettings['sessionNotes'];
  } catch {
    return {} as EmberSettings['sessionNotes'];
  }
})();

let settings: EmberSettings = {
  theme: storedRead.theme ?? 'stone',
  blobStyle: storedRead.blobStyle ?? 'buddy',
  blobSize: 'standard',
  conversationFontSize: storedRead.conversationFontSize ?? 14,
  composerSize: 'medium',
  interfaceSize: 'medium',
  sessionWindowHours: 48,
  hiddenInstances: [],
  dismissedOutages: [],
  hideToolCalls: false,
  reasoningDisplay: 'collapsed',
  showQuestions: true,
  expandToolCalls: false,
  toolDisplay: 'collapsed',
  showMessageDetails: true,
  showAvatars: true,
  compactSpacing: false,
  compactRail: false,
  railMode: 'normal' as const,
  autoFollow: true,
  splitView: false,
  showActivityRail: true,
  instanceDefaults: storedRead.instanceDefaults ?? {},
  delegatorModels: parseDelegatorModels(storedRead.delegatorModels),
  sessionNotes: storedNotes,
  quoteLinks: (() => { try { return JSON.parse(window.localStorage.getItem('ember-pi-quote-links') ?? '[]'); } catch { return []; } })(),
  // The mock is a fresh install with no read history: every finished assistant turn is unread,
  // which is what Home's cards and the per-message bubbles need to exercise.
  readMarks: storedRead.readMarks ?? {},
  readSince: storedRead.readSince ?? 0,
  mutedSessions: parseMutedSessions(storedRead.mutedSessions, storedRead.readMarks),
  composerDrafts: {},
  scheduledSessionBindings: {},
  autoArchiveScheduledRuns: true,
  updateCheckConsent: storedUpdateCheckConsent(storedRead),
  onboardingDismissedAt: storedRead.onboardingDismissedAt,
  avatarOverrides: parseAvatarOverrides(storedRead.avatarOverrides),
  avatarAssignments: parseAvatarAssignments(storedRead.avatarAssignments),
  projectColorAssignments: {},
  openSessions: fixtureParam === 'long-messages' ? ['pi:hearth::10'] : [],
  activeSession: fixtureParam === 'long-messages' ? 'pi:hearth::10' : null,
  minimizedSessions: [],
  piEndpoints: firstRunFixture
    ? []
    : [
        {
          // The onboarding fixture reports this as the local harness, so `localReady` is true and the
          // guide offers local setup. Every other fixture keeps `pi:hearth`, so
          // the ordinary mock is a *remote* host — which is what the rest of the suite expects.
          id: onboardingFixture ? 'pi:local' : ENDPOINT_ID,
          label: onboardingFixture ? 'This computer' : 'ember-harness (mock)',
          url: ENDPOINT.url ?? '',
          token: 'mock-token',
        },
      ],
  // The mock stands in for an app that started its own harness, so Settings → Instances → This
  // computer has something to show and rotate in a plain browser. The first-run fixture is the
  // opposite: a harness that did not start, so the guide's failure copy is what a person sees.
  localHarnessCanRotate: !firstRunFixture,
  // `onboardedAt` is what suppresses the guide on an existing install; the fixture omits it.
  ...(onboardingFixture ? { onboardingStartedAt: 1, onboardedAt: undefined } : {}),
  localHarnessState: firstRunFixture
    ? {
        kind: 'failed',
        notice:
          'The local Kiln server did not start: it did not answer on 127.0.0.1:3002 within 20s. You can still add a host in Settings → Computers. Log: ~/.ember/kiln.log',
      }
    : { kind: 'started', url: 'http://127.0.0.1:3002', notice: null },
  remoteAccessEnabled: false,
  remotePasswordConfigured: false,
};

/** Stands in for `~/.ember/hearth.token`, so the rotate button does something visible in the mock. */
let mockHarnessToken = 'amber-anchor-brisk-copper';
let mockKilnShared = false;

/** Explicit browser-only updater scenarios; normal dev/remote mocks have no updater capability.
 * ?updater=available|downloading|downloaded|error|disabled|unsupported|idle
 */
const updaterFixture = new URLSearchParams(window.location.search).get('updater');
const updateListeners = new Set<(state: UpdateSnapshot) => void>();
let updateSnapshot: UpdateSnapshot = {
  phase: updaterFixture === 'unsupported' ? 'idle' : (['checking', 'available', 'downloading', 'downloaded', 'error', 'disabled'].includes(updaterFixture ?? '') ? updaterFixture as UpdateSnapshot['phase'] : 'idle'),
  currentVersion: '1.22.0',
  version: '1.23.0',
  ...(['quiet-error', 'current'].includes(updaterFixture ?? '') ? { lastCheckedAt: Date.now(), lastCheckResult: updaterFixture === 'quiet-error' ? 'failed' as const : 'current' as const } : {}),
  supported: updaterFixture !== 'unsupported' && updaterFixture !== 'disabled',
  ...(updaterFixture === 'downloading' ? { progress: 42 } : {}),
};
const publishUpdate = (patch: Partial<UpdateSnapshot>) => {
  updateSnapshot = { ...updateSnapshot, ...patch };
  updateListeners.forEach(listener => listener(updateSnapshot));
  return updateSnapshot;
};

const mockShares = new Map<string, import('../types').SessionShareSnapshot>();
const mockShareListeners = new Set<(shares: import('../types').SessionShareSnapshot[]) => void>();
const publishMockShares = () => {
  const snapshot = [...mockShares.values()];
  mockShareListeners.forEach((listener) => listener(snapshot));
};

let nextMockContainerPort = 43002;
const mockContainerStatuses = new Map<string, Instance['status']>();
const emitMockInstancesUpdated = () => {
  eventListeners.forEach((listener) => listener({ instanceId: '*', type: 'ember:instances-updated' }));
};
const mockContainerInstances = (): Instance[] =>
  settings.piEndpoints
    .filter((endpoint) => Boolean(endpoint.container))
    .map((endpoint) => {
      const status = mockContainerStatuses.get(endpoint.id) ?? 'ready';
      return {
        id: endpoint.id,
        label: endpoint.label,
        kind: 'pi' as const,
        url: endpoint.url,
        status,
        attachable: status === 'ready',
        ...(endpoint.container?.kilnVersion ? { version: endpoint.container.kilnVersion } : {}),
      };
    });
const nextUniqueMockContainerName = (label: string): string => {
  const base =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 28) || 'sandbox';
  const takenIds = new Set(settings.piEndpoints.map((entry) => entry.id));
  const takenNames = new Set(settings.piEndpoints.map((entry) => entry.container?.containerName).filter(Boolean));
  let candidate = `ember-kiln-${base}`;
  if (!takenIds.has(`pi:${candidate}`) && !takenNames.has(candidate)) return candidate;
  for (let suffix = 2; suffix < 1_000; suffix += 1) {
    candidate = `ember-kiln-${base}-${suffix}`;
    if (!takenIds.has(`pi:${candidate}`) && !takenNames.has(candidate)) return candidate;
  }
  return `ember-kiln-${base}-${Date.now().toString(36).slice(-4)}`;
};
const allocateMockContainerPort = (): number => {
  const usedPorts = new Set(settings.piEndpoints.map((entry) => entry.container?.hostPort).filter(Boolean));
  while (usedPorts.has(nextMockContainerPort)) {
    nextMockContainerPort += 1;
  }
  const port = nextMockContainerPort;
  nextMockContainerPort += 1;
  return port;
};

export const bridge: EmberBridge = {
  appName: 'Ember',
  capabilities: {
    dockIcon: false,
    desktopUpdates: Boolean(updaterFixture),
    sessionSharing: true,
    containerManagement: true,
  },
  listInstances: async () => {
    const containers = mockContainerInstances();
    if (firstRunFixture || onboardingFixture) {
      const configured = settings.piEndpoints
        .filter((ep) => !ep.container)
        .map(({ id, label, url }) => ({ ...ENDPOINT, id, label, url }));
      return [...configured, ...containers];
    }
    if (outageFixture) return [ENDPOINT, OUTAGE_ENDPOINT, ...containers];
    if (fixtureParam === 'project-picker' && new URLSearchParams(window.location.search).has('pickerHosts')) {
      return [ENDPOINT, { ...ENDPOINT, id: 'pi:tower', label: 'Tower (mock)' }, ...containers];
    }
    return [ENDPOINT, ...containers];
  },
  // Synthetic only: browser review must never inspect or change the machine's network.
  testPiEndpoint: async draft => ({ outcome: 'ready', host: draft.label, message: 'The mock Kiln accepted the connection.' }),
  kilnSharing: async action => {
    if (action === 'enable') mockKilnShared = true;
    if (action === 'disable') mockKilnShared = false;
    return { state: mockKilnShared ? 'ready' : 'off', enabled: mockKilnShared, canChange: true, ...(mockKilnShared ? { url: 'http://100.64.0.99:3003' } : {}), message: mockKilnShared ? 'This computer’s mock Kiln is shared over the mock Tailscale connection.' : 'This computer’s Kiln is local only.' };
  },
  kilnSharingDetails: async () => mockKilnShared ? { url: 'http://100.64.0.99:3003', token: 'synthetic-sharing-token' } : null,
  getSettings: async () => settings,
  localHarnessToken: async (options?: { rotate?: boolean }) => {
    if (options?.rotate) {
      mockHarnessToken = generateToken();
    }
    return { ok: true, canManage: true, token: mockHarnessToken, url: ENDPOINT.url ?? 'http://127.0.0.1:3002' };
  },
  setSettings: async (patch: EmberSettingsPatch) => {
    if (patch.quoteLinks?.length && new URLSearchParams(window.location.search).has('failQuoteSave')) {
      await new Promise<void>((resolve) => annotationSaveReleases.push(resolve));
      throw new Error('Ember could not save this annotation. Retry to save its source link.');
    }
    if (patch.quoteLinks?.length && new URLSearchParams(window.location.search).has('failQuoteSaveOnce') && annotationSaveFailures++ === 0) throw new Error('Ember could not save this annotation. Retry to save its source link.');
    const { remotePassword: _remotePassword, updateCheckConsent: _consent, composerDraftChanges, ...safe } = patch;
    const consent = updateSnapshot.supported && updaterFixture ? localUpdateCheckChoice(patch) : undefined;
    if (consent) settings = { ...settings, updateCheckConsent: consent };
    const drafts = { ...settings.composerDrafts };
    for (const [key, draft] of Object.entries(composerDraftChanges ?? {})) {
      if (draft === null) delete drafts[key];
      else drafts[key] = draft;
    }
    if (patch.quoteLinks !== undefined) window.localStorage.setItem('ember-pi-quote-links', JSON.stringify(patch.quoteLinks));
    if (patch.sessionNotes !== undefined) window.localStorage.setItem(NOTES_KEY, JSON.stringify(patch.sessionNotes));
    settings = { ...settings, ...safe, delegatorModels: patch.delegatorModels === undefined ? settings.delegatorModels : parseDelegatorModels(patch.delegatorModels), mutedSessions: patch.mutedSessions === undefined ? settings.mutedSessions : parseMutedSessions(patch.mutedSessions, undefined), avatarAssignments: mergeAvatarAssignments(settings.avatarAssignments, patch.avatarAssignments), ...(patch.avatarOverrides ? { avatarOverrides: parseAvatarOverrides(patch.avatarOverrides) } : {}), ...(composerDraftChanges ? { composerDrafts: drafts } : {}) };
    if (consent || patch.onboardingDismissedAt !== undefined || patch.delegatorModels !== undefined || patch.avatarAssignments !== undefined || patch.readMarks !== undefined || patch.readSince !== undefined || patch.mutedSessions !== undefined || patch.instanceDefaults !== undefined || patch.avatarOverrides !== undefined || patch.theme !== undefined || patch.blobStyle !== undefined || patch.conversationFontSize !== undefined) {
      window.localStorage.setItem(
        READ_STATE_KEY,
        JSON.stringify({ readMarks: settings.readMarks, readSince: settings.readSince, mutedSessions: settings.mutedSessions, instanceDefaults: settings.instanceDefaults, delegatorModels: settings.delegatorModels, updateCheckConsent: settings.updateCheckConsent, onboardingDismissedAt: settings.onboardingDismissedAt, avatarOverrides: settings.avatarOverrides, avatarAssignments: settings.avatarAssignments, theme: settings.theme, blobStyle: settings.blobStyle, conversationFontSize: settings.conversationFontSize })
      );
    }
    return settings;
  },
  appVersion: async () => '0.25.0-dev',
  getUpdateState: async () => updateSnapshot,
  onUpdateState: (listener) => {
    updateListeners.add(listener);
    return () => { updateListeners.delete(listener); };
  },
  updateAction: async (action) => {
    if (!updaterFixture || !updateSnapshot.supported) return updateSnapshot;
    if (action === 'check') {
      publishUpdate({ phase: 'checking' });
      await new Promise(resolve => window.setTimeout(resolve, 250));
      return publishUpdate({ phase: 'available', lastCheckedAt: Date.now(), lastCheckResult: 'available' });
    }
    if (action === 'download') {
      publishUpdate({ phase: 'downloading', progress: 0 });
      for (const progress of [25, 50, 75, 100]) {
        await new Promise(resolve => window.setTimeout(resolve, 300));
        publishUpdate({ progress });
      }
      return publishUpdate({ phase: 'downloaded' });
    }
    // The fixture never reloads or stops any process.
    return publishUpdate({ phase: 'downloaded', message: 'The browser fixture does not restart Ember.' });
  },
  openExternal: async (target) => {
    if (/^https?:\/\//i.test(target)) window.open(target, '_blank', 'noopener');
    return true;
  },
  setAppIcon: async () => ({ ok: true }),
  // The real bridge appends to `ember-compact.log` in main; the mock keeps the same lines in
  // localStorage so a test can read back what the renderer reported.
  reportCompaction: async (line: string) => {
    const key = 'ember-compact-log';
    const previous = window.localStorage.getItem(key) ?? '';
    window.localStorage.setItem(key, `${previous}${line}\n`);
    return { ok: true };
  },
  request: async () => ({ ok: false, status: 404, data: { error: 'This mock serves the Hearth (pi) wire.' } }),
  piRequest: piRequest as EmberBridge['piRequest'],
  // `?fixture=hide-processes` only: what the UI asked to stop, so a test can read the wire back
  // instead of inferring it from what disappeared.
  ...(hideProcessesFixture
    ? { mockProcessStopCalls: () => processStopCalls.map((call) => ({ ...call })) }
    : {}),
  onEvent: (listener) => {
    eventListeners.add(listener);
    listener({ instanceId: ENDPOINT_ID, type: 'ember:stream-status', connected: true });
    return () => {
      eventListeners.delete(listener);
    };
  },
  eventStatus: async () => ({ [ENDPOINT_ID]: true }),
  getModelStats: async () => [],
  observeModels: async () => [],
  clearModelStats: async () => {},
  activityList: async () => ({ entries: [], cursor: undefined }),
  activitySearch: async () => ({ entries: [], cursor: undefined }),
  activityDays: async () => [],
  activityClear: async () => {},
  createSessionShare: async (input) => {
    const shareId = `mockshare_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    const snapshot: import('../types').SessionShareSnapshot = {
      shareId,
      endpointId: input.endpointId,
      sessionId: input.sessionId,
      url: `https://share.getemberbots.com/s/${shareId}#k=mockRoomKeyForDevPreview1234567890abcdef`,
      mode: input.mode ?? 'owner-approved',
      maxPrompts: input.maxPrompts === undefined ? 25 : input.maxPrompts,
      promptsUsed: 0,
      paused: false,
      connectedGuests: 0,
      guestNames: [],
      relayStatus: 'connected',
      hasJoinCode: Boolean(input.joinCode?.trim()),
      allowDocPreview: Boolean(input.allowDocPreview),
      createdAt: Date.now(),
    };
    mockShares.set(shareId, snapshot);
    publishMockShares();
    return snapshot;
  },
  updateSessionShare: async (input) => {
    const existing = mockShares.get(input.shareId);
    if (!existing) throw new Error('This shared session is no longer active.');
    const nextMax =
      input.maxPrompts !== undefined
        ? input.maxPrompts
        : input.addPrompts && existing.maxPrompts !== null
          ? existing.maxPrompts + input.addPrompts
          : existing.maxPrompts;
    const updated: import('../types').SessionShareSnapshot = {
      ...existing,
      ...(input.mode !== undefined ? { mode: input.mode } : {}),
      ...(input.paused !== undefined ? { paused: input.paused } : {}),
      ...(input.allowDocPreview !== undefined ? { allowDocPreview: input.allowDocPreview } : {}),
      maxPrompts: nextMax,
    };
    mockShares.set(input.shareId, updated);
    publishMockShares();
    return updated;
  },
  stopSessionShare: async (shareId) => {
    const deleted = mockShares.delete(shareId);
    publishMockShares();
    return deleted;
  },
  listSessionShares: async () => [...mockShares.values()],
  onSharesUpdated: (listener) => {
    mockShareListeners.add(listener);
    return () => {
      mockShareListeners.delete(listener);
    };
  },
  probeContainerRuntimes: async () => ({
    platform: 'macos',
    arch: 'arm64',
    recommendedRuntime: 'apple-container',
    readyRuntime: 'apple-container',
    startableRuntime: null,
    runtimes: [
      {
        runtime: 'apple-container',
        label: 'Apple container',
        recommended: true,
        installed: true,
        running: true,
        canStart: false,
        version: 'container 0.9.0',
        detail: 'Native Apple Virtualization micro-VMs ready.',
      },
      {
        runtime: 'podman',
        label: 'Podman',
        recommended: false,
        installed: false,
        running: false,
        canStart: false,
        detail: 'Podman is not installed on this Mac.',
        installCommand: 'brew install podman && podman machine init && podman machine start',
      },
    ],
    availableCredentials: { providers: true, gitIdentity: true, ghToken: false },
  }),
  startContainerRuntime: async () => ({ ok: true, message: 'Container runtime started.' }),
  pickContainerFolder: async () => '/workspace/sandbox',
  createContainerKiln: async (request) => {
    const label = typeof request.label === 'string' ? request.label.trim() : '';
    if (!label) {
      return { ok: false, message: 'Give your container a name before creating it.' };
    }
    const containerName = nextUniqueMockContainerName(label);
    const hostPort = allocateMockContainerPort();
    const workspaceHostPath = request.workspaceHostPath?.trim() || undefined;
    const passthrough = {
      providers: request.passthrough?.providers === true,
      gitIdentity: request.passthrough?.gitIdentity === true,
      ghToken: request.passthrough?.ghToken === true,
    };
    const seededCredentials: string[] = [];
    if (passthrough.providers) seededCredentials.push('model provider credentials');
    if (passthrough.gitIdentity) seededCredentials.push('Git author name/email');
    if (passthrough.ghToken) seededCredentials.push('GitHub CLI token');
    const endpoint: import('../types').PiEndpoint = {
      id: `pi:${containerName}`,
      label,
      url: `http://127.0.0.1:${hostPort}`,
      token: `mock-container-token-${hostPort}`,
      container: {
        runtime: request.runtime ?? 'apple-container',
        containerName,
        image: `ember-kiln-${request.preset ?? 'developer'}:1.27.0`,
        preset: request.preset ?? 'developer',
        hostPort,
        dataVolume: `${containerName}-data`,
        ...(workspaceHostPath
          ? { workspaceHostPath, ...(request.workspaceReadOnly ? { workspaceReadOnly: true } : {}) }
          : { workspaceVolume: `${containerName}-workspace` }),
        cpus: request.cpus ?? 2,
        memoryMb: request.memoryMb ?? 2048,
        lifetime: request.lifetime ?? 'persistent',
        kilnVersion: '1.27.0',
        passthrough,
      },
    };
    settings = {
      ...settings,
      piEndpoints: [...settings.piEndpoints.filter((entry) => entry.id !== endpoint.id), endpoint],
    };
    mockContainerStatuses.set(endpoint.id, 'ready');
    emitMockInstancesUpdated();
    return {
      ok: true,
      endpoint,
      seededCredentials,
      message: `${endpoint.label} is running and connected.`,
    };
  },
  containerKilnAction: async (endpointId, action) => {
    const endpoint = settings.piEndpoints.find((entry) => entry.id === endpointId);
    if (!endpoint || !endpoint.container) {
      return { ok: false, message: 'Could not find that container endpoint.' };
    }
    if (action === 'stop') {
      mockContainerStatuses.set(endpoint.id, 'unreachable');
      emitMockInstancesUpdated();
      return { ok: true, message: `${endpoint.label} stopped.` };
    }
    if (action === 'start' || action === 'restart') {
      mockContainerStatuses.set(endpoint.id, 'ready');
      emitMockInstancesUpdated();
      return { ok: true, message: `${endpoint.label} ${action === 'start' ? 'started' : 'restarted'}.` };
    }
    const nextVersion = '1.28.0';
    const updated: import('../types').PiEndpoint = {
      ...endpoint,
      container: {
        ...endpoint.container,
        image: `ember-kiln-${endpoint.container.preset}:${nextVersion}`,
        kilnVersion: nextVersion,
      },
    };
    settings = {
      ...settings,
      piEndpoints: settings.piEndpoints.map((entry) => (entry.id === endpoint.id ? updated : entry)),
    };
    mockContainerStatuses.set(endpoint.id, 'ready');
    emitMockInstancesUpdated();
    return {
      ok: true,
      endpoint: updated,
      message: `${endpoint.label} updated to Kiln ${nextVersion}.`,
    };
  },
  removeContainerKiln: async (endpointId, mode) => {
    const endpoint = settings.piEndpoints.find((entry) => entry.id === endpointId);
    if (!endpoint || !endpoint.container) {
      return { ok: false, message: 'Could not find that container endpoint.' };
    }
    settings = {
      ...settings,
      piEndpoints: settings.piEndpoints.filter((entry) => entry.id !== endpoint.id),
    };
    mockContainerStatuses.delete(endpoint.id);
    emitMockInstancesUpdated();
    if (mode === 'disconnect-only') {
      return { ok: true, message: `Disconnected ${endpoint.label} from Ember.` };
    }
    if (mode === 'delete-all') {
      return { ok: true, message: `Removed ${endpoint.label} and deleted its container data.` };
    }
    return { ok: true, message: `Removed container ${endpoint.label} and kept its data volume.` };
  },
};

// Keep the exported helpers referenced for tests/fixtures.
const contextCompactionCalls: number[] = [];
export const mockInternals = {
  conversations,
  processStopCalls,
  contextCompactionCalls,
  /** Assignment-only updates exercise summary freshness without a reply or a run_end. */
  setTask(id: number, task: MockConversation['task']) {
    const conversation = conversations.find((entry) => entry.id === id);
    if (!conversation) throw new Error('Unknown fixture conversation');
    conversation.task = task;
    emit(id, 'view');
  },
  deleteMockDoc(path: string) {
    mockDeletedDocs.add(path);
  },
  restoreMockDoc(path: string) {
    mockDeletedDocs.delete(path);
  },
  /** Deterministic current-context snapshots and invalidation; never runs a model. */
  setCurrentContext(id: number, tokens: number | undefined, epoch = 'initial', busy = false, historyTokens?: number) {
    const conversation = conversations.find((entry) => entry.id === id);
    if (!conversation) throw new Error('Unknown fixture conversation');
    conversation.currentContextTokens = tokens;
    conversation.currentContextHistoryTokens = historyTokens;
    conversation.currentContextEpoch = epoch;
    conversation.busy = busy;
    // run_start invalidates states only; this hook also changes session-summary metadata.
    // submission is the production hint that refreshes both sessions and states. Do not rely
    // on a safety poll (or an idle run_end) to make the synthetic snapshot observable.
    emit(id, 'submission');
    emit(id, 'usage_changed');
  },
};
