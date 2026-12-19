import { describe, expect, test } from 'bun:test';
import { railSearchEntries } from '../src/lib/railSearch';

const project = { id: 'app', name: 'App', path: '/work/app' };
const chat = { id: '1', instanceId: 'local', directory: project.path, updated: 10 };

describe('rail search', () => {
  test('keeps matching chats in one project without repeating the project as an empty result', () => {
    const other = { ...chat, id: '2', updated: 20 };
    const entries = railSearchEntries([chat, other], { local: [project] }, 'app');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: 'project', sessions: [other, chat] });
  });

  test('still offers the same project on another computer when it has no matching chat', () => {
    const entries = railSearchEntries([chat], { local: [project], remote: [project] }, 'work');
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ instanceId: 'local', sessions: [chat] });
    expect(entries[1]).toMatchObject({ instanceId: 'remote', sessions: [] });
  });
});
