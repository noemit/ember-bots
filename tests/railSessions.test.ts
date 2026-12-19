import { describe, expect, test } from 'bun:test';
import { activeRailSessions } from '../src/lib/railSessions';
import type { Session } from '../src/types';

const a: Session = { id: 'a', instanceId: 'local', directory: '/work/app', updated: 10 };
const b: Session = { ...a, id: 'b', updated: 20 };

describe('active rail sessions', () => {
  test('includes the selection outside the recency window without replacing fresher rows', () => {
    expect(activeRailSessions([b], a)).toEqual([b, a]);
    const updated = { ...a, title: 'New title' };
    expect(activeRailSessions([updated, b], a)).toEqual([updated, b]);
  });

  test('deduplicates only within the same host', () => {
    const remote = { ...a, instanceId: 'remote' };
    expect(activeRailSessions([a, a, remote])).toEqual([a, remote]);
  });

  test('an old selection cannot bring back a hidden chat or a worker', () => {
    const hidden = { ...a, archived: 1 };
    const worker = { ...a, id: 'worker', kind: 'worker' as const };
    expect(activeRailSessions([hidden, worker], a)).toEqual([]);
    expect(activeRailSessions([b], worker)).toEqual([b]);
  });
});
