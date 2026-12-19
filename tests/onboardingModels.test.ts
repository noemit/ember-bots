import { describe, expect, test } from 'bun:test';
import { groupOnboardingModels } from '../src/lib/onboardingModels';
import { piModelsToModelList } from '../src/lib/piMapping';
import type { PiProviderInfo } from '../src/piApi';
import type { ModelOption } from '../src/types';

const makeModel = (providerID: string, providerName: string, modelID: string, label: string): ModelOption => ({
  providerID,
  modelID,
  label,
  details: {
    name: label,
    providerName,
    reasoning: false,
    toolcall: true,
    attachment: false,
    inputs: [],
    variants: [],
  },
});

const makeProvider = (id: string, name: string, overrides: Partial<PiProviderInfo> = {}): PiProviderInfo => ({
  id,
  name,
  credential: null,
  envVar: null,
  custom: false,
  ...overrides,
});

describe('onboarding default model dropdown filtering & sorting', () => {
  test('one Gateway credential unlocks both model lists with the same default model identity', () => {
    const gateway = 'vercel-ai-gateway';
    const { models } = piModelsToModelList([
      { provider: gateway, id: 'amazon/ergo-1.0', name: 'Ergo 1.0' },
      { provider: gateway, id: 'moonshotai/kimi-k3-fast', name: 'Kimi K3 Fast' },
    ], undefined);
    const provider = makeProvider(gateway, 'Vercel AI Gateway');
    expect(groupOnboardingModels(models, [provider], true)).toEqual([]);
    const groups = groupOnboardingModels(models, [{ ...provider, credential: 'api_key' }], true);
    expect(groups.map(group => group.label)).toEqual(['Vercel Token Pass', 'Vercel AI Gateway']);
    expect(groups[0].models).toEqual([models[0]]);
    expect(groups[0].models[0]).toBe(groups[1].models[0]);
    expect(groups[1].models).toEqual(models);
  });

  test('filters strictly to connected providers and sorts providers & models alphabetically', () => {
    const models = [
      makeModel('openai', 'OpenAI', 'gpt-5', 'GPT-5'),
      makeModel('deepseek', 'DeepSeek', 'deepseek-v4', 'DeepSeek V4 Pro'),
      makeModel('deepseek', 'DeepSeek', 'deepseek-flash', 'DeepSeek V4.1 Flash'),
      makeModel('anthropic', 'Anthropic', 'claude-sonnet', 'Claude Sonnet'),
      makeModel('deepinfra', 'DeepInfra', 'qwen-3', 'Qwen 3'),
    ];
    const catalog = [
      makeProvider('openai', 'OpenAI'),
      makeProvider('deepseek', 'DeepSeek', { credential: 'api_key' }),
      makeProvider('anthropic', 'Anthropic'),
      makeProvider('deepinfra', 'DeepInfra', { envVar: 'DEEPINFRA_API_KEY' }),
    ];

    const groups = groupOnboardingModels(models, catalog, true);
    expect(groups.map((g) => g.providerId)).toEqual(['deepinfra', 'deepseek']);
    expect(groups[0].label).toBe('DeepInfra (environment key)');
    expect(groups[1].label).toBe('DeepSeek');
    expect(groups[1].models.map((m) => m.label)).toEqual(['DeepSeek V4 Pro', 'DeepSeek V4.1 Flash']);
  });

  test('piModelsToModelList sorts models alphabetically by providerName then label', () => {
    const result = piModelsToModelList(
      [
        { provider: 'openai', providerName: 'OpenAI', id: 'gpt-5', name: 'Zed Model' },
        { provider: 'deepseek', providerName: 'DeepSeek', id: 'ds-b', name: 'Beta' },
        { provider: 'deepseek', providerName: 'DeepSeek', id: 'ds-a', name: 'Alpha' },
      ],
      undefined
    );
    expect(result.models.map((m) => `${m.details.providerName}:${m.label}`)).toEqual([
      'DeepSeek:Alpha',
      'DeepSeek:Beta',
      'OpenAI:Zed Model',
    ]);
  });
});
