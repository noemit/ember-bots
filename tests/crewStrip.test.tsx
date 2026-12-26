import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { helperTray, BRICK_CLASS } from '../src/components/CrewStrip';
import type { AvatarIdentity, BallState, Session } from '../src/types';

/**
 * The crew strip renders to markup, no browser: these tests hold the *qualities* that a wrapped
 * brick strip introduced, not pixels. They exist because the strip is the only place a leader's
 * workers appear — a worker lost from it is a conversation the human cannot reach.
 */

/**
 * Server rendering has to happen without a DOM, and `api.test.ts` leaves `globalThis.window` set to a
 * transport stub for the rest of the process. The strip renders through `motion`, which takes the
 * browser path as soon as `window` exists and then throws on a stub that has no `addEventListener`
 * — so this file puts the DOM back the way SSR expects it and restores the stub afterwards.
 */
let stubbedWindow: unknown;
beforeAll(() => {
  const scope = globalThis as { window?: unknown };
  stubbedWindow = scope.window;
  delete scope.window;
});
afterAll(() => {
  if (stubbedWindow !== undefined) (globalThis as { window?: unknown }).window = stubbedWindow;
});

/** A direct worker of `hearth::lead`. */
const worker = (id: string, extra: Partial<Session> = {}): Session => ({
  id,
  instanceId: 'hearth',
  kind: 'worker',
  lead: { instanceId: 'hearth', sessionId: 'lead' },
  title: `Worker ${id}`,
  ...extra,
});

/**
 * A leader identity. `projectKey` matters: it puts `blobColor` on the `var(--blob-N)` branch, so the
 * tint has to survive being composed with a CSS variable rather than a hex.
 */
const leader: AvatarIdentity = {
  sessionKey: 'hearth::lead',
  colorSeed: 'lead-colour',
  shapeSeed: 'lead-shape',
  motionSeed: 'lead-motion',
  projectKey: 'ember',
};

/** An identity with no group and no override: `blobColor` hands back a raw hex here. */
const ungroupedLeader: AvatarIdentity = {
  sessionKey: 'hearth::lead',
  colorSeed: 'lead-colour',
  shapeSeed: 'lead-shape',
  motionSeed: 'lead-motion',
};

const tray = ({ workers = [], ...props }: Partial<Parameters<typeof helperTray>[0]> & { workers?: Session[] }) =>
  helperTray({
    onOpenWorker: () => {}, blobStyle: 'buddy', ...props,
    rows: props.rows ?? workers.map(worker => ({ worker, depth: 1, group: worker })),
  });
const render = (props: Parameters<typeof tray>[0]) => renderToStaticMarkup(tray(props).content);

/** How many bricks the markup draws. One per worker, plus one per extra blocked worker. */
const bricks = (html: string) => html.split('data-crew-brick=""').length - 1;

describe('the crew strip is a compact list of helpers', () => {
  const crew = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id) => worker(id));

  test('one row per worker, separated by fine rules', () => {
    const html = render({ workers: crew, stateFor: () => 'active' });
    expect(bricks(html)).toBe(7);
    expect(html).toContain('<ul');
    // One list item per worker and nothing else: the minimiser lives on the shelf's Crew tab now,
    // so the strip cannot grow a chip of its own chrome.
    expect(html.split('<li').length - 1).toBe(7);
    expect(html).not.toContain('aria-label="Minimize crew"');
  });

  test('chips, not chips inside a card: the strip draws no surface of its own', () => {
    // Reported from use: the bricks read as chips *in a card*, because that is what they were — a
    // bordered, filled, shadowed Card wrapped around a list of already-bordered chips, adding a
    // second surface between the composer band and the work.
    const html = render({ workers: crew, stateFor: () => 'active' });
    expect(html).not.toContain('bg-background/80');
    expect(html).not.toContain('shadow-sm');
    expect(html).not.toContain('data-slot="card"');
    // It is still one named group, so the strip keeps a boundary a screen reader can announce.
    expect(html).toContain('role="group"');
    expect(html).toMatch(/role="group"[^>]+aria-label="Helpers"/);
  });

  test('a large crew is bounded without losing nested questions, inactive helpers or keyboard controls', () => {
    const many = Array.from({ length: 20 }, (_, index) => worker('live-' + index));
    const html = render({
      workers: [...many, worker('finished')],
      stateFor: (session) => session.id === 'finished' ? 'idle' : 'active',
      onToggleYolo: () => {},
      rows: [...many.map((entry) => ({ worker: entry, depth: 1, group: entry })), { worker: worker('deep', { needsInput: true, title: 'Deep question' }), depth: 2, group: many[0] }, { worker: worker('finished'), depth: 1, group: worker('finished') }],
    });
    expect(bricks(html)).toBe(21);
    expect(html).toContain('max-h-48');
    expect(html).toContain('overflow-y-auto');
    // The scrollable list is keyboard reachable and names the helper chats it opens.
    expect(html).toMatch(/<ul[^>]+tabindex="0"[^>]+aria-label="Helper chats[^"]*"/);
    expect(html).toContain('focus-visible:ring-inset');
    for (const session of many) {
      expect(html).toContain('aria-label="' + session.title + '"');
      expect(html).toContain('aria-label="Turn on YOLO mode for ' + session.title + '"');
    }
    expect(html).not.toContain('Worker finished');
    expect(html).not.toContain('Inactive Helpers');
    expect(html).toContain('aria-label="Deep question"');
    expect(html).not.toContain('overflow-hidden');
  });

  test('the working helper keeps a compact title beside its busy blob', () => {
    const html = render({ workers: [worker('a')], stateFor: () => 'active' });
    expect(html).toContain('line-clamp-2');
    expect(html).toContain('data-tray-preview');
    expect(html).toContain('data-mood="busy"');
  });

  test('each brick is a real button that opens its worker', () => {
    const html = render({ workers: [worker('a')], stateFor: () => 'active' });
    expect(html).toContain('aria-label="Worker a"');
    expect(html).toContain('title="Open Worker a — working"');
  });

  test('the name stays the worker title; the status is its description', () => {
    // Two reasons to keep them apart: a worker is looked up by its title (agents, e2e, the human),
    // and a screen reader should still hear the status. `aria-label` overrides the brick's contents,
    // so the word has to reach AT some other way — a described-by word does, without growing names.
    const html = render({ workers: [worker('a')], stateFor: () => 'active' });
    expect(html).toContain('aria-label="Worker a"');
    const described = html.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(described).toBeTruthy();
    expect(html).toContain(`id="${described}"`);
    expect(html).toContain('data-tray-meta');
    expect(html).toMatch(/>working<\/span>/);
  });
});

describe('every helper has a status blob', () => {
  for (const [state, mood] of [['needs-input', 'input'], ['error', 'error'], ['unknown', 'unknown']] as const) {
    test(`an unpromoted ${state} worker shows its ${mood} mood`, () => {
      const html = render({ workers: [worker('a')], stateFor: () => state });
      expect(html).toContain(`data-mood="${mood}"`);
      expect(bricks(html)).toBe(1);
    });
  }

  test('specific workspace moods distinguish questions, approvals and reasoning', () => {
    for (const mood of ['question', 'input', 'thinking'] as const) {
      const html = render({
        workers: [worker('a', { needsInput: mood !== 'thinking' })],
        stateFor: () => mood === 'thinking' ? 'active' : 'needs-input',
        moodFor: () => mood,
      });
      expect(html).toContain(`data-mood="${mood}"`);
    }
  });

  test('crew membership is enough when the host omits kind', () => {
    const html = render({ workers: [worker('a', { kind: undefined })], stateFor: () => 'active' });
    expect(html).toContain('data-mood="busy"');
    expect(html).toContain('aria-label="Worker a"');
  });

  test('a promoted bot link keeps its blob and bot badge', () => {
    const html = render({ workers: [worker('a', { promotedTo: 'peer-1' })], stateFor: () => 'idle' });
    expect(html).toMatch(/class="blob(?: |")/);
    expect(html).toContain('>bot<');
  });
});

describe('readable status beside each preview', () => {
  /**
   * One live brick of `a` in the requested state, with a busy worker beside it: a crew whose every
   * worker is idle starts collapsed, and these assertions are about the brick, not the pill.
   */
  const one = (state: BallState, extra: Partial<Session> = {}) =>
    render({
      workers: [worker('busy', { title: 'Busy' }), worker('a', extra)],
      stateFor: (session) => (session.id === 'a' ? state : 'active'),
    });

  test('a promoted bot keeps its identity and idle status', () => {
    const html = one('idle', { promotedTo: 'peer-1' });
    expect(html).toContain('aria-label="Worker a"');
    expect(html).toContain('title="Open the persistent bot for Worker a — idle"');
    expect(html).toContain('>idle</span>');
    expect(html).not.toContain('bg-highlight px-1');
  });

  test('"needs input" still says it out loud', () => {
    // The exception that matters: this is the whole reason the strip is on screen.
    const html = one('needs-input');
    expect(html).toContain('>needs input<');
    // The word and the surface, not an outline: chips carry no borders at all now.
    expect(html).toContain('font-medium text-highlight');
    expect(html).toContain('data-tray-meta');
    expect(html).not.toContain('border-highlight');
  });

  test('"failed" keeps a destructive status, not a neutral word', () => {
    const failed = one('error');
    expect(failed).toContain('text-destructive');
    expect(failed).toContain('data-mood="error"');
    expect(failed).toContain('title="Open Worker a — failed"');
    expect(failed).toContain('>failed</span>');
    const working = one('active');
    expect(working).not.toContain('data-mood="error"');
  });

  test('an unanswered host shows a neutral blob and says "status unknown"', () => {
    // No answer is not a verdict — the reasoning the old status badge carried.
    const html = one('unknown');
    expect(html).toContain('data-mood="unknown"');
    expect(html).toContain('title="Open Worker a — status unknown"');
    expect(html).toContain('>status unknown</span>');
    expect(html).not.toContain('bg-highlight px-1');
  });

  test('the task verdict, not a stale host poll, determines whether a helper looks busy', () => {
    const task = { id: 't1', title: 'Check config', status: 'working' } as const;
    const row = (state: BallState, extra: Partial<Session>) =>
      render({ workers: [worker('a', extra)], stateFor: () => state });
    expect(row('idle', { task })).toContain('data-mood="busy"');
    expect(row('active', { task: { ...task, status: 'waiting' } })).toContain('data-mood="idle"');
    expect(row('active', { task: { ...task, status: 'blocked' } })).toContain('data-mood="input"');
    expect(row('active', { task, needsInput: true })).toContain('data-mood="question"');
  });
});

describe('neutral rows preserve the leader relationship without tinted cards', () => {
  test('a leader identity never adds a surface or outline to a thread', () => {
    for (const identity of [leader, ungroupedLeader]) {
      const html = render({ workers: [worker('a')], leaderIdentity: identity, stateFor: () => 'active' });
      expect(html).not.toContain('color-mix');
      expect(html).toContain('data-mood="busy"');
      expect(html).toContain('data-tray-meta');
    }
  });

  test('the group still names its leader', () => {
    expect(render({ workers: [worker('a')], leaderTitle: 'Lead agent', stateFor: () => 'active' }))
      .toMatch(/role="group"[^>]+aria-label="Helpers for Lead agent"/);
  });
});

describe('inactive helpers', () => {
  const crew = [
    worker('busy', { title: 'Busy' }),
    worker('done1', { title: 'Done one' }),
    worker('done2', { title: 'Done two' }),
  ];
  const stateFor = (session: Session): BallState => (session.id === 'busy' ? 'active' : 'idle');

  test('older idle chats start folded without implying completion', () => {
    const html = render({ workers: crew, stateFor });
    const history = tray({ workers: crew, stateFor }).inactiveHelpers;
    expect(history?.count).toBe(2);
    expect(bricks(renderToStaticMarkup(history?.content))).toBe(3);
    expect(bricks(html)).toBe(1);
    expect(html).not.toContain('Inactive Helpers');
    expect(html).not.toContain('Completed');
    expect(html).not.toContain('disclosure-mark');
  });

  test('the count excludes active and promoted helpers and disappears at zero', () => {
    expect(tray({ workers: crew.slice(0, 2), stateFor }).inactiveHelpers?.count).toBe(1);
    expect(tray({ workers: crew.slice(0, 1), stateFor }).inactiveHelpers).toBeUndefined();
    // A promoted worker is a standing relationship: it stays a brick however quiet it is.
    const promoted = tray({
      workers: [worker('busy', { title: 'Busy' }), worker('done1', { title: 'Done one', promotedTo: 'peer-1' })],
      stateFor,
    });
    expect(promoted.inactiveHelpers).toBeUndefined();
    expect(renderToStaticMarkup(promoted.content)).toContain('>bot<');
  });
});

describe('the parts that must survive the layout change', () => {
  test('a resting crew still draws its chips, because folding belongs to the shelf', () => {
    // The strip used to collapse itself to a "Crew 2 · resting" pill whenever every worker was idle,
    // which made a settled crew look like something you had put away. Folding is now an explicit
    // action on the shelf, and the chips are always the chips.
    const html = render({
      workers: [worker('a'), worker('b')],
      stateFor: (session) => (session.id === 'a' ? 'active' : 'idle'),
    });
    // Only the idle helper folds away; the shelf stays open.
    expect(bricks(html)).toBe(1);
    expect(html).not.toContain('Worker b');
    expect(html).not.toContain('resting');
  });

  test('YOLO stays visible and clickable when it is on', () => {
    // The same shield and the same word the composer uses: "auto" named the mechanism rather than
    // the mode, so one feature looked like two.
    const on = render({
      workers: [worker('a')],
      stateFor: () => 'active',
      autoAcceptByKey: { 'hearth::a': true },
      onToggleYolo: () => {},
    });
    expect(on).toContain('aria-pressed="true"');
    expect(on).toContain('aria-label="Turn off YOLO mode for Worker a"');
    expect(on).toContain('lucide-shield-check');
    expect(on).toContain('Yolo');
    // Off is a hover/focus control, so seven bricks do not carry seven YOLO words.
    const off = render({
      workers: [worker('a')],
      stateFor: () => 'active',
      autoAcceptByKey: { 'hearth::a': false },
      onToggleYolo: () => {},
    });
    expect(off).toContain('aria-pressed="false"');
    expect(off).toContain('aria-label="Turn on YOLO mode for Worker a"');
  });

  test('without a toggle the YOLO state is still shown, read-only', () => {
    const html = render({ workers: [worker('a')], stateFor: () => 'active', autoAcceptByKey: { 'hearth::a': true } });
    expect(html).toContain('Yolo');
    expect(html).toContain('lucide-shield-check');
    expect(html).not.toContain('aria-pressed');
  });

  test('the word collapses to the shield on a narrow strip, and @container never sits on the brick itself', () => {
    // `@container` (`container-type: inline-size`) on a shrink-to-fit `inline-flex` brick applies
    // inline-size containment, collapsing every brick to its 12px padding while its contents paint
    // over its neighbours. The strip wrapper (`group/strip`) owns `@container`; `BRICK_CLASS` must
    // never carry it.
    expect(BRICK_CLASS).not.toContain('@container');
    const html = render({
      workers: [worker('a')],
      stateFor: () => 'active',
      autoAcceptByKey: { 'hearth::a': true },
      onToggleYolo: () => {},
    });
    expect(html).toContain('group/strip @container');
    expect(html).not.toMatch(/data-crew-brick=""[^>]*@container/);
    expect(html).toContain('hidden @[420px]:inline">Yolo<');
  });

  test('a blocked grandchild renders once beneath its lead, not as a detached alert', () => {
    const parent = worker('a');
    const deep = worker('deep', { lead: { instanceId: 'hearth', sessionId: 'a' }, needsInput: true, title: 'Deep ask' });
    const html = render({ rows: [
      { worker: parent, depth: 1, group: parent },
      { worker: deep, depth: 2, group: parent },
    ], stateFor: (item) => item.id === 'deep' ? 'needs-input' : 'idle' });
    expect(bricks(html)).toBe(2);
    expect(html).toContain('data-thread-depth="2"');
    expect(html).toContain('data-thread-group="Worker a"');
    expect(html).toContain('Under Worker a, level 2.');
    expect(html).not.toContain('pl-6 border-l-2');
    expect(html).toContain('· via Worker a');
    expect(html).not.toContain('Inactive Helpers');
  });

  test('a crew with nobody in it renders nothing at all', () => {
    expect(render({ rows: [] })).toBe('');
  });
});


describe('explicit completion remains host-owned', () => {
  test('an explicit assignment only folds when the completion matches', () => {
    const task = { id: 'task-a', title: 'Assigned purpose', status: 'done' as const };
    const completion = { task: task.id, summary: 'Reported outcome', evidence: 'Source evidence', remaining: 'Nothing reported', requestId: 'r', at: 1 };
    const matching = tray({ workers: [worker('a', { task: { ...task, completion } })] });
    expect(matching.inactiveHelpers?.count).toBe(1);
    expect(renderToStaticMarkup(matching.inactiveHelpers?.content)).toContain('aria-label="Inactive Helpers"');
    expect(bricks(renderToStaticMarkup(matching.content))).toBe(0);
    for (const extra of [
      { task },
      { task: { ...task, completion: { ...completion, task: 'old-task' } } },
    ]) {
      const html = render({ workers: [worker('a', extra)], stateFor: () => 'idle' });
      expect(bricks(html)).toBe(1);
      expect(html).not.toContain('Inactive Helpers');
      expect(html).not.toContain('Completed');
    }
  });
});

for (const outcome of ['blocked', 'incomplete', 'handoff-needed'] as const) {
  test(`unfinished ${outcome} stays directly openable without an inline report`, () => {
    const task = worker('unfinished', { task: { id: 'unfinished:1', title: 'Fix navigation', status: outcome,
      completion: { outcome, task: 'unfinished:1', requestId: 'report', at: 1, summary: 'Not delivered', evidence: 'Regression still failing', remaining: 'Review source and fix the guard' } } });
    const html = render({ rows: [{ worker: task, group: task, depth: 1 }], stateFor: () => 'idle' });
    expect(html).not.toContain('Inactive Helpers');
    expect(html).toContain('Open source chat for Fix navigation');
    expect(html).not.toContain('<details');
    expect(html).not.toContain('Regression still failing');
    expect(html).not.toContain('undefined');
  });
}
