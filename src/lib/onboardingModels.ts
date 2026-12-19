import type { PiProviderInfo } from '../piApi';
import type { ModelOption } from '../types';
import { groupModelsByProvider } from './modelGroups';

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

  return groupModelsByProvider(filtered, id => byProviderInfo.get(id)?.name).map(({ id, title, models }) => {
    const info = byProviderInfo.get(models[0].providerID);
    const label = info && !info.credential && info.envVar ? `${title} (environment key)` : title;
    return {
      providerId: id,
      label,
      models: models.sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' })),
    };
  });
}
