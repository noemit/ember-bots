import { describe, expect, test } from 'bun:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hearthModels } from '../src/models';
import { credentialEnvVar } from '../src/credentials';
import { vercelAIGatewayWithDiscovery } from '../src/provider-discovery';
import { openCodeGoWithDiscovery, OPENCODE_ZEN } from '../src/model-discovery';

describe('OpenCode Go and Vercel AI Gateway providers', () => {
  test('registers opencode-go and vercel-ai-gateway and removes antigravity', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kiln-providers-'));
    const { models } = await hearthModels(join(dir, 'auth.json'), { modelsStoreFile: join(dir, 'models.json') });
    const ids = models.getProviders().map((provider) => provider.id);
    expect(ids).toContain('opencode');
    expect(ids).toContain('opencode-go');
    expect(ids).toContain('vercel-ai-gateway');
    expect(ids).not.toContain('antigravity');
  });

  test('maps OPENCODE_API_KEY to opencode-go and AI_GATEWAY_API_KEY to vercel-ai-gateway', () => {
    expect(credentialEnvVar('opencode-go', { OPENCODE_API_KEY: 'sk-test' })).toBe('OPENCODE_API_KEY');
    expect(credentialEnvVar('vercel-ai-gateway', { AI_GATEWAY_API_KEY: 'vck_test' })).toBe('AI_GATEWAY_API_KEY');
    expect(OPENCODE_ZEN.baseUrls['anthropic-messages']).toBe('https://opencode.ai/inference/anthropic');
  });

  test('openCodeGoWithDiscovery exposes shipped OpenCode Go models', () => {
    const provider = openCodeGoWithDiscovery();
    expect(provider.id).toBe('opencode-go');
    expect(provider.getModels().length).toBeGreaterThan(0);
  });

  test('vercelAIGatewayWithDiscovery overlays live language models with tool-use', async () => {
    const provider = vercelAIGatewayWithDiscovery();
    expect(provider.id).toBe('vercel-ai-gateway');
    expect(provider.getModels().some((model) => model.id === 'zai/glm-5.3')).toBe(true);

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      Response.json({
        object: 'list',
        data: [
          {
            id: 'amazon/ergo-test-live',
            name: 'Ergo Test Live',
            type: 'language',
            context_window: 1048576,
            max_tokens: 131072,
            tags: ['tool-use', 'reasoning'],
            modalities: { input: ['text'], output: ['text'] },
            pricing: { input: '0.000001', output: '0.000003', input_cache_read: '0.0000001' },
          },
          {
            id: 'alibaba/video-only',
            name: 'Video Only',
            type: 'video',
            tags: [],
          },
        ],
      })) as typeof fetch;

    try {
      let updated = false;
      await provider.refreshModels?.({
        allowNetwork: true,
        signal: new AbortController().signal,
        publish: async (pub) => {
          pub.update();
          updated = true;
          return true;
        },
      } as Parameters<NonNullable<typeof provider.refreshModels>>[0]);
      expect(updated).toBe(true);
      const refreshed = provider.getModels();
      const ergo = refreshed.find((model) => model.id === 'amazon/ergo-test-live');
      expect(ergo).toBeDefined();
      expect(ergo?.cost.input).toBeCloseTo(1, 5);
      expect(ergo?.cost.output).toBeCloseTo(3, 5);
      expect(refreshed.some((model) => model.id === 'alibaba/video-only')).toBe(false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
