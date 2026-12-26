import { describe, expect, test } from 'bun:test';
import type { Harness, Storage } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { computeHostUsage } from '../src/usage';

describe('Kiln authoritative host usage', () => {
  test('distinguishes calls without token reports from explicit zeroes', async () => {
    const entry = (model: string, usage?: unknown) => ({ model: [{ role: 'assistant', provider: 'fixture', model, usage }] });
    const storage = {
      scanConversations: async () => ({ items: [{ id: 1 }] }),
      scanEntries: async () => ({ items: [
        entry('missing'), entry('missing', { cost: { total: 0.1 } }),
        entry('partial'), entry('partial', { input: 0, output: 0 }),
      ] }),
    } as unknown as Storage;
    const { models } = await computeHostUsage({} as Harness, storage, BACKGROUND_CONTEXT);
    expect(models.find(row => row.modelID === 'missing')).toMatchObject({ calls: 2, tokenCalls: 0 });
    expect(models.find(row => row.modelID === 'partial')).toMatchObject({ calls: 2, tokenCalls: 1, inputTokens: 0, outputTokens: 0 });
  });

  test('counts toolUse turns, background workers, and ?sinceMs filtering', async () => {
    const now = Date.now();
    const oldTs = now - 10 * 86_400_000;
    const entriesByConv: Record<number, unknown[]> = {
      1: [
        {
          id: 1,
          conversationId: 1,
          model: [
            {
              role: 'assistant',
              provider: 'deepseek',
              model: 'deepseek-flash',
              timestamp: now - 5_000,
              durationMs: 1_000,
              stopReason: 'toolUse',
              usage: { input: 1000, output: 200, cacheRead: 500, cacheWrite: 0, cost: { total: 0.11 } },
            },
          ],
        },
        {
          id: 2,
          conversationId: 1,
          model: [
            {
              role: 'assistant',
              provider: 'deepseek',
              model: 'deepseek-flash',
              timestamp: now - 2_000,
              durationMs: 500,
              stopReason: 'stop',
              usage: { input: 500, output: 100, cacheRead: 0, cacheWrite: 0, cost: { total: 0.02 } },
            },
          ],
        },
      ],
      2: [
        {
          id: 3,
          conversationId: 2,
          model: [
            {
              role: 'assistant',
              provider: 'deepseek',
              model: 'deepseek-flash',
              timestamp: oldTs,
              durationMs: 500,
              stopReason: 'stop',
              usage: { input: 500, output: 100, cacheRead: 0, cacheWrite: 0, cost: { total: 1.0 } },
            },
          ],
        },
        {
          id: 4,
          conversationId: 2,
          model: [
            {
              role: 'assistant',
              provider: 'openai-codex',
              model: 'gpt-5.3-codex',
              timestamp: now - 1_000,
              durationMs: 800,
              stopReason: 'stop',
              usage: { input: 200, output: 50, cacheRead: 0, cacheWrite: 0, cost: { total: 0.2 } },
            },
          ],
        },
      ],
    };

    const storage = {
      scanConversations: async () => ({ items: [{ id: 1 }, { id: 2 }] }),
      scanEntries: async ({ conversationId }: { conversationId: number }) => ({
        items: entriesByConv[conversationId] ?? [],
      }),
    } as unknown as Storage;

    const recent = await computeHostUsage({} as Harness, storage, BACKGROUND_CONTEXT, { sinceMs: now - 60_000 });
    expect(recent.totalCalls).toBe(3);
    expect(recent.totalCost).toBeCloseTo(0.13, 5);
    const ds = recent.models.find((m) => m.providerID === 'deepseek');
    expect(ds?.calls).toBe(2);
    expect(ds?.cost).toBeCloseTo(0.13, 5);
    const codex = recent.models.find((m) => m.providerID === 'openai-codex');
    expect(codex?.subscriptionIncluded).toBe(true);

    const all = await computeHostUsage({} as Harness, storage, BACKGROUND_CONTEXT);
    expect(all.totalCalls).toBe(4);
    expect(all.totalCost).toBeCloseTo(1.13, 5);
  });
});
