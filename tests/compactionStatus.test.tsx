import { expect, test } from 'bun:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ContextCompactionStatus from '../src/components/ContextCompactionStatus';
import type { Session } from '../src/types';
import { withTestRoot } from './fixtures/reactRoot';

const render = (change: Partial<Session>) =>
  renderToStaticMarkup(<ContextCompactionStatus session={{ ...change } as Session} host="Tower" onCompact={() => {}} />);

test('progress, no-op and failures never report a successful compaction', () => {
  expect(render({})).toBe('');
  const pending = render({ compacting: true });
  expect(pending).toMatch(/summarizing/i);
  expect(pending).not.toContain('Summary saved');
  expect(render({ compactionFailure: { error: 'provider refused', trigger: 'threshold' } })).toBe('');
  const failed = render({ compactionFailure: { error: 'provider refused', trigger: 'overflow' } });
  expect(failed).toContain('Tower');
  expect(failed).toMatch(/retry/i);
  expect(failed).not.toMatch(/provider refused|Summary saved/);
});

test('an existing historical summary is not announced as a newly completed attempt', () => {
  expect(render({ contextCompaction: { entryId: 42, reason: 'threshold' }, currentContextTokens: 5000 })).toBe('');
});

test('a session with undefined epoch/tokens on initial mount displays its very first compaction pill after mount', async () => {
  await withTestRoot(async ({ render: renderLive, text }) => {
    await renderLive(<ContextCompactionStatus session={{} as Session} host="Tower" onCompact={() => {}} />);
    expect(text()).toBe('');

    await renderLive(
      <ContextCompactionStatus
        session={{ compacting: true } as Session}
        host="Tower"
        onCompact={() => {}}
      />
    );
    expect(text()).toContain('Summarizing earlier messages');

    await renderLive(
      <ContextCompactionStatus
        session={{
          contextCompaction: { entryId: 7, reason: 'threshold' },
          currentContextEpoch: '7',
          currentContextTokens: 3200,
        } as Session}
        host="Tower"
        onCompact={() => {}}
      />
    );
    expect(text()).toContain('Summary saved');
  });

  // Fast compaction finishing between polls (no intermediate compacting: true observed).
  await withTestRoot(async ({ render: renderLive, text }) => {
    await renderLive(<ContextCompactionStatus session={{} as Session} host="Tower" onCompact={() => {}} />);
    expect(text()).toBe('');

    await renderLive(
      <ContextCompactionStatus
        session={{
          contextCompaction: { entryId: 9, reason: 'manual' },
          currentContextEpoch: '9',
          currentContextTokens: 2100,
        } as Session}
        host="Tower"
        onCompact={() => {}}
      />
    );
    expect(text()).toContain('Summary saved');
    expect(text()).not.toContain('automatically');
  });
});

test('a historical compaction present on initial mount stays suppressed across context hydration until a newer compaction lands', async () => {
  await withTestRoot(async ({ render: renderLive, text }) => {
    await renderLive(
      <ContextCompactionStatus
        session={{ contextCompaction: { entryId: 42, reason: 'threshold' } } as Session}
        host="Tower"
        onCompact={() => {}}
      />
    );
    expect(text()).toBe('');

    await renderLive(
      <ContextCompactionStatus
        session={{
          contextCompaction: { entryId: 42, reason: 'threshold' },
          currentContextEpoch: '42',
          currentContextTokens: 5000,
        } as Session}
        host="Tower"
        onCompact={() => {}}
      />
    );
    expect(text()).toBe('');

    await renderLive(
      <ContextCompactionStatus
        session={{
          contextCompaction: { entryId: 43, reason: 'manual' },
          currentContextEpoch: '43',
          currentContextTokens: 3500,
        } as Session}
        host="Tower"
        onCompact={() => {}}
      />
    );
    expect(text()).toContain('Summary saved');

    await renderLive(
      <ContextCompactionStatus
        session={{ currentContextEpoch: 'initial', contextCompaction: null } as Session}
        host="Tower"
        onCompact={() => {}}
      />
    );
    expect(text()).toBe('');
  });
});
