import { describe, expect, test } from 'bun:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Harness } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { createModels } from '@earendil-works/pi-ai';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { COORDINATOR_REMOVED_TOOL_NAMES, coordinatorRemovedTools, hearthRegistry } from '../src/registry';
import { summaryOf } from '../src/server/summary';
import { MetaDoc } from '../src/meta';

describe('Kiln coordinator toolPolicy', () => {
  test('removes direct execution tools on coordinator while keeping session/read/view/ask and leaving workers unrestricted', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kiln-coord-'));
    const storage = await openNodeSqliteStorage(join(dir, 'hearth.sqlite'));
    const registry = hearthRegistry(dir);
    const harness = await Harness.open(
      storage,
      {
        models: createModels(),
        registry,
        env: ({ cwd }) => new NodeExecutionEnv({ cwd: cwd ?? dir }),
      },
      BACKGROUND_CONTEXT
    );

    const removed = coordinatorRemovedTools();
    expect(removed.map((t) => t.name).sort()).toEqual([...COORDINATOR_REMOVED_TOOL_NAMES].sort());

    const coord = await harness.createConversation(
      { ownership: { kind: 'ownerless' }, agent: { tools: { remove: removed } } },
      BACKGROUND_CONTEXT
    );
    await harness.commit(async (tx) => {
      const meta = await tx.doc(MetaDoc, coord.id);
      meta.toolPolicy = 'coordinator';
    }, BACKGROUND_CONTEXT);

    const coordSummary = await summaryOf(harness, { id: coord.id }, storage);
    expect(coordSummary.toolPolicy).toBe('coordinator');

    const coordAgent = await coord.agent(BACKGROUND_CONTEXT);
    const coordToolNames = new Set(coordAgent.tools.map((t) => t.name));
    for (const blocked of COORDINATOR_REMOVED_TOOL_NAMES) {
      expect(coordToolNames.has(blocked)).toBe(false);
    }
    expect(coordToolNames.has('session')).toBe(true);
    expect(coordToolNames.has('read')).toBe(true);
    expect(coordToolNames.has('ask')).toBe(true);

    // A fresh worker conversation has full tools by default.
    const worker = await harness.createConversation({ ownership: { kind: 'ownerless' } }, BACKGROUND_CONTEXT);
    const workerAgent = await worker.agent(BACKGROUND_CONTEXT);
    const workerToolNames = new Set(workerAgent.tools.map((t) => t.name));
    expect(workerToolNames.has('bash')).toBe(true);
    expect(workerToolNames.has('write')).toBe(true);
    expect(workerToolNames.has('edit')).toBe(true);
    expect(workerToolNames.has('session')).toBe(true);

    await harness.close(BACKGROUND_CONTEXT);
  });
});
