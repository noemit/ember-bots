import { describe, expect, test } from 'bun:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import OnboardingWizard from '../src/components/OnboardingWizard';
import type { OnboardingState } from '../src/lib/onboarding';

const ensureRenderableGlobals = () => {
  const scope = globalThis as { window?: Record<string, unknown> };
  const current = scope.window ?? {};
  if (typeof current.addEventListener === 'function') return;
  scope.window = {
    ...current,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
};

const state: OnboardingState = {
  localReady: true,
  loadedSessionLists: [],
  remoteReady: false,
  targetInstanceId: 'local',
};

describe('OnboardingWizard decorative backdrop', () => {
  test('renders a clean background without decorative radial gradients or blurred backdrop blobs', () => {
    ensureRenderableGlobals();
    const html = renderToStaticMarkup(
      <OnboardingWizard
        open
        startAtWelcome
        state={state}
        instanceDefaults={{}}
        modelsByInstance={{}}
        onRefreshModels={() => undefined}
        localProblem={null}
        instances={[{ id: 'local', label: 'This computer', kind: 'pi', status: 'ready', attachable: true }]}
        endpoints={[]}
        onDismiss={() => undefined}
        onRetryLocal={async () => undefined}
        onRefreshInstances={() => undefined}
        onChange={() => undefined}
        onStartAgent={() => undefined}
      />
    );

    expect(html).toContain('data-testid="onboarding"');
    expect(html).not.toContain('data-testid="onboarding-lava-glow"');
    expect(html).not.toContain('radial-gradient');
    expect(html).not.toContain('blur-[40px]');
    expect(html).not.toContain('blur-[48px]');
    expect(html).not.toContain('feTurbulence');
    expect(html).not.toContain('feMorphology');

    // Welcome step's visible bots (including crystal and lava) and setup copy render intact.
    expect(html).toContain('blob-buddy');
    expect(html).toContain('blob-crystal');
    expect(html).toContain('blob-lava');
    expect(html).toContain('blob-mosaic');
    expect(html).toContain('Welcome to Ember');
    expect(html).toContain('data-testid="onboarding-preflight"');
    expect(html).not.toContain('What are Kilns?');
  });
});
