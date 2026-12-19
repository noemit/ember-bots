import type { Context } from "@earendil-works/chord/context";
import type { Cursor, Harness, Storage } from "@earendil-works/pi-durable";
import { allConversations } from "./crew";

const SCAN_PAGE = 200;

/** Providers whose billing is a flat-rate subscription rather than per-token API spend. */
export const SUBSCRIPTION_PROVIDERS: ReadonlySet<string> = new Set(["openai-codex", "github-copilot"]);

export type ModelUsageSummary = {
  providerID: string;
  modelID: string;
  calls: number;
  tokenCalls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cost: number;
  costSamples: number;
  subscriptionIncluded: boolean;
  errors: number;
  aborted: number;
  medianDurationMs?: number;
  medianRateTokPerSec?: number;
  lastUsedAt: number;
};

export type HostUsageReport = {
  sinceMs: number | null;
  models: ModelUsageSummary[];
  totalCalls: number;
  totalCost: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCacheReadTokens: number;
  totalCacheWriteTokens: number;
};

type AssistantModelMessage = {
  role?: unknown;
  provider?: unknown;
  model?: unknown;
  timestamp?: unknown;
  durationMs?: unknown;
  stopReason?: unknown;
  rawStopReason?: unknown;
  errorMessage?: unknown;
  usage?: {
    input?: unknown;
    output?: unknown;
    cacheRead?: unknown;
    cacheWrite?: unknown;
    cost?: { total?: unknown };
  };
};

const num = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;

const median = (values: number[]): number | undefined => {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

/**
 * Compute authoritative per-model usage & spend across all conversations on this Kiln
 * (roots, workers, scheduled runs, CLI sessions, and all intermediate `toolUse` turns).
 */
export async function computeHostUsage(
  _harness: Harness,
  storage: Storage,
  context: Context,
  options: { sinceMs?: number } = {}
): Promise<HostUsageReport> {
  const sinceMs =
    options.sinceMs !== undefined && Number.isFinite(options.sinceMs) && options.sinceMs > 0
      ? options.sinceMs
      : undefined;

  const conversations = await allConversations(storage, context);
  type Bucket = {
    providerID: string;
    modelID: string;
    calls: number;
    tokenCalls: number;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    cost: number;
    costSamples: number;
    errors: number;
    aborted: number;
    durations: number[];
    rates: number[];
    lastUsedAt: number;
  };
  const buckets = new Map<string, Bucket>();

  for (const record of conversations) {
    let cursor: Cursor | undefined;
    for (;;) {
      const page = await storage.scanEntries({ conversationId: record.id }, SCAN_PAGE, cursor, context);
      for (const entry of page.items) {
        const modelArray = (entry as { model?: readonly AssistantModelMessage[] }).model;
        const msg = Array.isArray(modelArray) ? modelArray[0] : undefined;
        if (!msg || msg.role !== "assistant") continue;
        const providerID = typeof msg.provider === "string" && msg.provider.trim() ? msg.provider.trim() : undefined;
        const modelID = typeof msg.model === "string" && msg.model.trim() ? msg.model.trim() : undefined;
        if (!providerID || !modelID) continue;

        const timestamp = typeof msg.timestamp === "number" && Number.isFinite(msg.timestamp) ? msg.timestamp : 0;
        if (sinceMs !== undefined && timestamp < sinceMs) continue;

        const key = `${providerID}\0${modelID}`;
        let bucket = buckets.get(key);
        if (!bucket) {
          bucket = {
            providerID,
            modelID,
            calls: 0,
            tokenCalls: 0,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            cost: 0,
            costSamples: 0,
            errors: 0,
            aborted: 0,
            durations: [],
            rates: [],
            lastUsedAt: 0,
          };
          buckets.set(key, bucket);
        }

        bucket.calls += 1;
        if (timestamp > bucket.lastUsedAt) bucket.lastUsedAt = timestamp;

        // The totals alone cannot distinguish a reported zero from absent usage.
        const usage = msg.usage;
        if (usage && [usage.input, usage.output, usage.cacheRead, usage.cacheWrite].some(
          (value) => typeof value === "number" && Number.isFinite(value) && value >= 0
        )) bucket.tokenCalls += 1;
        const input = num(msg.usage?.input);
        const output = num(msg.usage?.output);
        const cacheRead = num(msg.usage?.cacheRead);
        const cacheWrite = num(msg.usage?.cacheWrite);
        bucket.inputTokens += input;
        bucket.outputTokens += output;
        bucket.cacheReadTokens += cacheRead;
        bucket.cacheWriteTokens += cacheWrite;

        const turnCost = msg.usage?.cost?.total;
        if (typeof turnCost === "number" && Number.isFinite(turnCost) && turnCost > 0) {
          bucket.cost += turnCost;
          bucket.costSamples += 1;
        }

        const isError = msg.stopReason === "error" || msg.rawStopReason === "error";
        const isAborted =
          isError &&
          typeof msg.errorMessage === "string" &&
          /abort|cancel/i.test(msg.errorMessage);
        if (isAborted) bucket.aborted += 1;
        else if (isError) bucket.errors += 1;

        const durationMs =
          typeof msg.durationMs === "number" && Number.isFinite(msg.durationMs) && msg.durationMs > 0
            ? msg.durationMs
            : undefined;
        if (durationMs !== undefined && !isError && !isAborted) {
          bucket.durations.push(durationMs);
          if (output > 0) bucket.rates.push(output / (durationMs / 1000));
        }
      }
      if (!page.next) break;
      cursor = page.next;
    }
  }

  const models: ModelUsageSummary[] = [...buckets.values()]
    .map((bucket) => ({
      providerID: bucket.providerID,
      modelID: bucket.modelID,
      calls: bucket.calls,
      tokenCalls: bucket.tokenCalls,
      inputTokens: bucket.inputTokens,
      outputTokens: bucket.outputTokens,
      cacheReadTokens: bucket.cacheReadTokens,
      cacheWriteTokens: bucket.cacheWriteTokens,
      cost: bucket.cost,
      costSamples: bucket.costSamples,
      subscriptionIncluded: SUBSCRIPTION_PROVIDERS.has(bucket.providerID),
      errors: bucket.errors,
      aborted: bucket.aborted,
      medianDurationMs: median(bucket.durations),
      medianRateTokPerSec: median(bucket.rates),
      lastUsedAt: bucket.lastUsedAt,
    }))
    .sort((a, b) => b.calls - a.calls || b.lastUsedAt - a.lastUsedAt);

  let totalCalls = 0;
  let totalCost = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalCacheWriteTokens = 0;
  for (const model of models) {
    totalCalls += model.calls;
    if (!model.subscriptionIncluded) totalCost += model.cost;
    totalInputTokens += model.inputTokens;
    totalOutputTokens += model.outputTokens;
    totalCacheReadTokens += model.cacheReadTokens;
    totalCacheWriteTokens += model.cacheWriteTokens;
  }

  return {
    sinceMs: sinceMs ?? null,
    models,
    totalCalls,
    totalCost,
    totalInputTokens,
    totalOutputTokens,
    totalCacheReadTokens,
    totalCacheWriteTokens,
  };
}
