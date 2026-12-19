import type { PiProviderInfo } from '../piApi';
import type { ModelOption } from '../types';

export type OnboardingModelGroup = {
  providerId: string;
  label: string;
  models: ModelOption[];
};

/**
 * Filter and sort onboarding default-model options so only connected providers appear,
 * grouped by provider and sorted alphabetically (case-insensitive).
 */
export function groupOnboardingModels(
  models: readonly ModelOption[],
  providerCatalog: readonly PiProviderInfo[] | null,
  isPiInstance: boolean
): OnboardingModelGroup[] {
  const byProviderInfo = new Map<string, PiProviderInfo>();
  if (providerCatalog) {
    for (const provider of providerCatalog) byProviderInfo.set(provider.id, provider);
  }

  const filtered =
    isPiInstance && providerCatalog
      ? models.filter((model) => {
          const info = byProviderInfo.get(model.providerID);
          if (info) return Boolean(info.credential || info.envVar || info.custom);
          return model.providerID === 'ollama' || model.providerID === 'lmstudio';
        })
      : [...models];

  const grouped = new Map<string, { label: string; models: ModelOption[] }>();
  for (const model of filtered) {
    const info = byProviderInfo.get(model.providerID);
    const baseName = model.details?.providerName || info?.name || model.providerID;
    const label = info && !info.credential && info.envVar ? `${baseName} (environment key)` : baseName;
    const existing = grouped.get(model.providerID);
    if (existing) existing.models.push(model);
    else grouped.set(model.providerID, { label, models: [model] });
  }

  return [...grouped.entries()]
    .map(([providerId, entry]) => ({
      providerId,
      label: entry.label,
      models: [...entry.models].sort((a, b) =>
        a.label.localeCompare(b.label, undefined, { sensitivity: 'base' })
      ),
    }))
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));
}
