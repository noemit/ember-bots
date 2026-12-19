import * as React from 'react';
import { ChartColumn } from 'lucide-react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { retryModelStats, summarizeUsage, useModelStats } from '@/lib/modelStats';
import { piLoadUsage, type PiHostUsageModel } from '../piApi';
import type { ModelList } from '../api';
import { modelRefKey, type Instance } from '../types';

type Props = {
  instances: Instance[];
  modelsByInstance: Record<string, ModelList>;
};

const ALL = '__all';
const RANGES: Array<{ days: number; label: string }> = [
  { days: 1, label: 'Today' },
  { days: 7, label: 'Last 7 days' },
  { days: 30, label: 'Last 30 days' },
  { days: 90, label: 'Last 90 days' },
  { days: 0, label: 'All time' },
];

const seconds = (ms: number | undefined) => (ms === undefined ? '—' : `${(ms / 1000).toFixed(1)}s`);
const rate = (value: number | undefined) => (value === undefined ? '—' : `${Math.round(value)} tok/s`);
const formatTokens = (count: number): string => {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return String(Math.round(count));
};
const formatUsd = (amount: number): string => {
  if (amount <= 0) return '$0.00';
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  if (amount < 1) return `$${amount.toFixed(3)}`;
  return `$${amount.toFixed(2)}`;
};

type AggregatedUsageRow = {
  providerID: string;
  modelID: string;
  count: number;
  totalCost: number;
  costSamples: number;
  subscriptionIncluded: boolean;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  duration?: number;
  rate?: number;
  errors: number;
  lastUsed: number;
  instances: [string, number][];
};

const sinceForDays = (days: number, now: number): number | undefined => {
  if (days <= 0) return undefined;
  if (days === 1) {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    return start.getTime();
  }
  return now - days * 86_400_000;
};

/**
 * Authoritative model usage across connected Kilns (`GET /usage`) with local `modelStats`
 * fallback for OpenChamber or legacy Kilns.
 */
export default function ModelUsagePanel({ instances, modelsByInstance }: Props) {
  const { records, error, loading } = useModelStats();
  const [instanceId, setInstanceId] = React.useState(ALL);
  const [days, setDays] = React.useState(30);
  const effectiveInstanceId =
    instanceId === ALL || instances.some((instance) => instance.id === instanceId) ? instanceId : ALL;

  const [hostReports, setHostReports] = React.useState<Record<string, PiHostUsageModel[] | null>>({});
  const [loadingHosts, setLoadingHosts] = React.useState(false);

  const readyPiIds = React.useMemo(
    () =>
      instances
        .filter((instance) => instance.kind === 'pi' && instance.status === 'ready')
        .map((instance) => instance.id),
    [instances]
  );

  React.useEffect(() => {
    let cancelled = false;
    const targetIds =
      effectiveInstanceId === ALL
        ? readyPiIds
        : readyPiIds.includes(effectiveInstanceId)
          ? [effectiveInstanceId]
          : [];
    if (targetIds.length === 0) {
      setHostReports({});
      setLoadingHosts(false);
      return;
    }
    setLoadingHosts(true);
    const sinceMs = sinceForDays(days, Date.now());
    void Promise.all(
      targetIds.map(async (id) => [id, (await piLoadUsage(id, sinceMs).catch(() => null))?.models ?? null] as const)
    ).then((entries) => {
      if (cancelled) return;
      const next: Record<string, PiHostUsageModel[] | null> = {};
      for (const [id, list] of entries) next[id] = list;
      setHostReports(next);
      setLoadingHosts(false);
    });
    return () => {
      cancelled = true;
    };
  }, [readyPiIds, effectiveInstanceId, days]);

  const usage = React.useMemo((): AggregatedUsageRow[] => {
    const groups = new Map<
      string,
      AggregatedUsageRow & { instanceCounts: Map<string, number>; durationSum: number; durationWeight: number; rateSum: number; rateWeight: number }
    >();

    const upsertHostRow = (instId: string, row: PiHostUsageModel) => {
      const key = JSON.stringify([row.providerID, row.modelID]);
      let group = groups.get(key);
      if (!group) {
        group = {
          providerID: row.providerID,
          modelID: row.modelID,
          count: 0,
          totalCost: 0,
          costSamples: 0,
          subscriptionIncluded: row.subscriptionIncluded,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          errors: 0,
          lastUsed: 0,
          instances: [],
          instanceCounts: new Map(),
          durationSum: 0,
          durationWeight: 0,
          rateSum: 0,
          rateWeight: 0,
        };
        groups.set(key, group);
      }
      group.count += row.calls;
      group.totalCost += row.cost;
      group.costSamples += row.costSamples;
      group.subscriptionIncluded = group.subscriptionIncluded || row.subscriptionIncluded;
      group.inputTokens += row.inputTokens;
      group.outputTokens += row.outputTokens;
      group.cacheReadTokens += row.cacheReadTokens;
      group.errors += row.errors;
      group.lastUsed = Math.max(group.lastUsed, row.lastUsedAt);
      group.instanceCounts.set(instId, (group.instanceCounts.get(instId) ?? 0) + row.calls);
      if (row.medianDurationMs !== undefined) {
        group.durationSum += row.medianDurationMs * row.calls;
        group.durationWeight += row.calls;
      }
      if (row.medianRateTokPerSec !== undefined) {
        group.rateSum += row.medianRateTokPerSec * row.calls;
        group.rateWeight += row.calls;
      }
    };

    const authoritativeInstances = new Set<string>();
    for (const [instId, list] of Object.entries(hostReports)) {
      if (list === null) continue;
      authoritativeInstances.add(instId);
      for (const row of list) upsertHostRow(instId, row);
    }

    // Fallback to local observations only for instances without authoritative Kiln `/usage`.
    const fallbackRecords = records.filter((record) => {
      if (effectiveInstanceId !== ALL && record.instanceId !== effectiveInstanceId) return false;
      return !authoritativeInstances.has(record.instanceId);
    });
    const fallbackDays = days === 0 ? 3650 : days;
    const localSummary = summarizeUsage(fallbackRecords, { days: fallbackDays });
    for (const entry of localSummary) {
      const key = JSON.stringify([entry.providerID, entry.modelID]);
      let group = groups.get(key);
      if (!group) {
        group = {
          providerID: entry.providerID,
          modelID: entry.modelID,
          count: 0,
          totalCost: 0,
          costSamples: 0,
          subscriptionIncluded: entry.providerID === 'openai-codex' || entry.providerID === 'github-copilot',
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          errors: 0,
          lastUsed: 0,
          instances: [],
          instanceCounts: new Map(),
          durationSum: 0,
          durationWeight: 0,
          rateSum: 0,
          rateWeight: 0,
        };
        groups.set(key, group);
      }
      group.count += entry.count;
      group.totalCost += entry.totalCost;
      group.costSamples += entry.costSamples;
      group.errors += entry.errors;
      group.lastUsed = Math.max(group.lastUsed, entry.lastUsed);
      for (const [id, count] of entry.instances) {
        group.instanceCounts.set(id, (group.instanceCounts.get(id) ?? 0) + count);
      }
      if (entry.duration !== undefined) {
        group.durationSum += entry.duration * entry.count;
        group.durationWeight += entry.count;
      }
      if (entry.rate !== undefined) {
        group.rateSum += entry.rate * entry.count;
        group.rateWeight += entry.count;
      }
    }

    return [...groups.values()]
      .map((group) => ({
        providerID: group.providerID,
        modelID: group.modelID,
        count: group.count,
        totalCost: group.totalCost,
        costSamples: group.costSamples,
        subscriptionIncluded: group.subscriptionIncluded,
        inputTokens: group.inputTokens,
        outputTokens: group.outputTokens,
        cacheReadTokens: group.cacheReadTokens,
        duration: group.durationWeight > 0 ? group.durationSum / group.durationWeight : undefined,
        rate: group.rateWeight > 0 ? group.rateSum / group.rateWeight : undefined,
        errors: group.errors,
        lastUsed: group.lastUsed,
        instances: [...group.instanceCounts].sort((a, b) => b[1] - a[1]),
      }))
      .sort((a, b) => b.count - a.count || b.lastUsed - a.lastUsed);
  }, [hostReports, records, effectiveInstanceId, days]);

  const catalogue = React.useMemo(() => {
    const map = new Map<string, { label: string; provider: string }>();
    Object.values(modelsByInstance).forEach((list) =>
      list.models.forEach((model) => {
        map.set(modelRefKey(model), {
          label: model.details.name || model.label,
          provider: model.details.providerName,
        });
      })
    );
    return map;
  }, [modelsByInstance]);
  const instanceLabels = React.useMemo(
    () => new Map(instances.map((instance) => [instance.id, instance.label])),
    [instances]
  );
  const total = usage.reduce((sum, entry) => sum + entry.count, 0);
  const totalCost = usage.reduce((sum, entry) => sum + (entry.subscriptionIncluded ? 0 : entry.totalCost), 0);

  return (
    <section
      data-testid="usage-panel"
      className="flex min-h-0 w-full flex-1 flex-col gap-3"
      aria-label="Model usage"
    >
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-[14px] font-semibold tracking-wide text-highlight">Usage</h1>
        <p className="text-[12px] text-muted-foreground">
          All model calls across your instances, including background tasks and tool steps.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Select value={effectiveInstanceId} onValueChange={setInstanceId}>
          <SelectTrigger size="sm" className="w-[170px] text-xs" aria-label="Instance">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All instances</SelectItem>
            {instances.map((instance) => (
              <SelectItem key={instance.id} value={instance.id}>
                {instance.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={String(days)} onValueChange={(value) => setDays(Number(value))}>
          <SelectTrigger size="sm" className="w-[130px] text-xs" aria-label="Date range">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {RANGES.map((range) => (
              <SelectItem key={range.days} value={String(range.days)}>
                {range.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="ml-auto text-[11px] tabular-nums text-muted-foreground">
          {total} calls · {usage.length} models{totalCost > 0 ? ` · ${formatUsd(totalCost)} API spend` : ''}
        </span>
      </div>

      {error ? (
        <div role="alert" className="text-xs text-destructive">
          {error}{' '}
          <button type="button" onClick={() => void retryModelStats()} className="underline">
            Retry
          </button>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {(loading || loadingHosts) && usage.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-12 text-center text-[12px] text-muted-foreground">
            Loading model usage…
          </div>
        ) : usage.length === 0 && !error ? (
          <div className="flex flex-col items-center gap-2 py-12 text-center text-[12px] text-muted-foreground">
            <ChartColumn className="size-5" />
            No model calls observed in this range.
          </div>
        ) : usage.length === 0 ? null : (
          <ul className="flex flex-col gap-1.5">
            {usage.map((entry) => {
              const key = modelRefKey(entry);
              const known = catalogue.get(key);
              const share = total ? entry.count / total : 0;
              const hasTokens = entry.inputTokens > 0 || entry.outputTokens > 0 || entry.cacheReadTokens > 0;
              return (
                <li key={key} className="flex flex-col gap-1.5 rounded-lg border p-2.5">
                  <div className="flex items-baseline gap-2">
                    <span className="min-w-0 truncate text-[13px] font-medium" title={key}>
                      {known?.label ?? entry.modelID}
                    </span>
                    <span className="min-w-0 truncate text-[11px] text-muted-foreground">
                      {known?.provider ?? entry.providerID}
                    </span>
                    <span className="ml-auto flex-none text-[11px] tabular-nums text-muted-foreground">
                      {entry.count} · {Math.round(share * 100)}%
                    </span>
                  </div>
                  <div className="h-1 overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-highlight"
                      style={{ width: `${Math.max(share * 100, 1)}%` }}
                    />
                  </div>
                  <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] tabular-nums text-muted-foreground">
                    <span>median {seconds(entry.duration)}</span>
                    <span>{rate(entry.rate)}</span>
                    <span>
                      {entry.subscriptionIncluded
                        ? 'Included in subscription'
                        : entry.costSamples > 0 && entry.totalCost > 0
                          ? formatUsd(entry.totalCost)
                          : '—'}
                    </span>
                    {hasTokens ? (
                      <span>
                        {formatTokens(entry.inputTokens + entry.cacheReadTokens)} in
                        {entry.cacheReadTokens > 0 ? ` (${formatTokens(entry.cacheReadTokens)} cached)` : ''} ·{' '}
                        {formatTokens(entry.outputTokens)} out
                      </span>
                    ) : null}
                    {entry.errors ? <span className="text-destructive">{entry.errors} errors</span> : null}
                  </div>
                  {effectiveInstanceId === ALL && entry.instances.length > 0 ? (
                    <div className="truncate text-[11px] text-muted-foreground">
                      {entry.instances
                        .map(([id, count]) => `${instanceLabels.get(id) ?? id} ${count}`)
                        .join(' · ')}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <p className="text-[10px] text-muted-foreground">
        Calls are individual model turns (including tool-use steps and background tasks); spend reflects
        provider-reported API rates.
      </p>
    </section>
  );
}
