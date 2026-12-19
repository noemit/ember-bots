import type { ModelOption } from '../types';

export type ModelGroup = { id: string; title: string; models: ModelOption[] };

export const VERCEL_GATEWAY = 'vercel-ai-gateway';
// A picker section, never a provider ID for credentials, saved choices or requests.
export const TOKEN_PASS = { id: 'vercel-ai-gateway:token-pass', title: 'Vercel Token Pass' };
const featured = new Set([
  'zai/glm-5.3',
  'zai/glm-5.3-flash',
  'moonshotai/kimi-k3',
  'moonshotai/kimi-k3.1-pro',
  'deepseek/deepseek-v4.1-flash-1017',
  'deepseek/deepseek-v4.1-flash-1214',
  'amazon/ergo-1.0',
]);

export function groupModelsByProvider(
  models: readonly ModelOption[],
  providerName?: (id: string) => string | undefined,
): ModelGroup[] {
  const byProvider = new Map<string, ModelGroup>();
  for (const model of models) {
    const id = model.providerID;
    const group = byProvider.get(id) ?? { id, title: model.details?.providerName || providerName?.(id) || id, models: [] };
    group.models.push(model);
    byProvider.set(id, group);
  }
  const groups = [...byProvider.values()].sort((a, b) =>
    a.title.localeCompare(b.title, undefined, { sensitivity: 'base' })
  );
  const gateway = byProvider.get(VERCEL_GATEWAY);
  if (gateway) {
    const shortlist = gateway.models.filter(model => featured.has(model.modelID));
    if (shortlist.length) groups.splice(groups.indexOf(gateway), 0, { ...TOKEN_PASS, models: shortlist });
  }
  return groups;
}
