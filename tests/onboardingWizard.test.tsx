import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import OnboardingWizard from '../src/components/OnboardingWizard';
import ProvidersSettings from '../src/components/ProvidersSettings';
import type { OnboardingState, OnboardingStepId } from '../src/lib/onboarding';
import type { Instance, InstanceDefaults, ModelOption, PiEndpoint } from '../src/types';

const baseState: OnboardingState = {
  localReady: true,
  loadedSessionLists: [],
  remoteReady: false,
  targetInstanceId: 'pi:local',
};

const piInstance: Instance = {
  id: 'pi:local',
  label: 'This computer',
  url: 'http://127.0.0.1:3002',
  status: 'ready',
  kind: 'pi',
};

const openchamberInstance: Instance = {
  id: 'local',
  label: 'This computer',
  url: 'http://127.0.0.1:3000',
  status: 'ready',
  kind: 'openchamber',
};

const endpoint: PiEndpoint = {
  id: 'pi:local',
  label: 'This computer',
  url: 'http://127.0.0.1:3002',
  token: 'secret',
};

const offeredModels: ModelOption[] = [
  { providerID: 'anthropic', modelID: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5' },
];

function withMockWindow<T>(run: () => T): T {
  const scope = globalThis as { window?: unknown };
  const previous = scope.window;
  const existing = typeof previous === 'object' && previous !== null ? (previous as Record<string, unknown>) : {};
  scope.window = {
    addEventListener: () => {},
    removeEventListener: () => {},
    ...existing,
    ember: {
      piRequest: async () => ({ status: 200, json: { providers: [] } }),
      openExternal: async () => undefined,
    },
  };
  try {
    return run();
  } finally {
    if (previous === undefined) delete scope.window;
    else scope.window = previous;
  }
}

function renderWizard(overrides: {
  open?: boolean;
  startAtWelcome?: boolean;
  initialStepOverride?: OnboardingStepId;
  state?: OnboardingState;
  instances?: Instance[];
  endpoints?: PiEndpoint[];
  models?: ModelOption[];
  instanceDefaults?: Record<string, InstanceDefaults>;
} = {}) {
  return withMockWindow(() =>
    renderToStaticMarkup(
      <OnboardingWizard
        open={overrides.open ?? true}
        startAtWelcome={overrides.startAtWelcome ?? true}
        initialStepOverride={overrides.initialStepOverride}
        state={overrides.state ?? baseState}
        instanceDefaults={overrides.instanceDefaults ?? {}}
        modelsByInstance={{ [overrides.state?.targetInstanceId ?? 'pi:local']: { models: overrides.models ?? offeredModels, defaultModelId: null } }}
        onRefreshModels={() => undefined}
        localProblem={null}
        instances={overrides.instances ?? [piInstance]}
        endpoints={overrides.endpoints ?? [endpoint]}
        onDismiss={() => undefined}
        onRetryLocal={async () => undefined}
        onRefreshInstances={() => undefined}
        onChange={() => undefined}
        onStartAgent={() => undefined}
      />
    )
  );
}

describe('OnboardingWizard UX, Dialog containment, responsive layout & copy', () => {
  test('renders nothing when closed and preserves Radix modal dialog contract when open', () => {
    expect(renderWizard({ open: false })).toBe('');

    const html = renderWizard({ startAtWelcome: true });
    expect(html).toContain('data-testid="onboarding"');
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-labelledby="onboarding-title"');
    expect(html).toContain('data-state="open"');
    expect(html).toContain('id="onboarding-title"');
    expect(html).toContain('data-testid="onboarding-surface"');
    expect(html).toContain('data-testid="onboarding-next"');

    // Radix FocusScope makes the dialog container focusable (tabindex="-1") and DialogDescription uses a span rather than a <p> so Welcome <p> font-size checks stay >= 16px.
    expect(html).toContain('tabindex="-1"');
    expect(html).toMatch(/<span class="sr-only" id="radix-[^"]+">/);
    // Initial Welcome screen has no Back button, no Step X of Y header, and no Skip for now.
    expect(html).not.toContain('Skip for now');
    expect(html).not.toContain('Step 1 of');
    expect(html).not.toContain('>Back<');
    // Sidebar with steps is hidden on Welcome and Setup choice.
    expect(html).not.toContain('aria-label="Setup steps"');
    expect(html).toContain('data-testid="welcome-bots"');
    expect(html).not.toContain('What are Kilns?');

    const firstRunSetupHtml = renderWizard({ startAtWelcome: true, initialStepOverride: 'setup' });
    expect(firstRunSetupHtml).not.toContain('Skip for now');

    const setupHtml = renderWizard({ startAtWelcome: false, initialStepOverride: 'setup' });
    expect(setupHtml).not.toContain('aria-label="Setup steps"');
    expect(setupHtml).toContain('Skip for now');
    expect(setupHtml.indexOf('Skip for now')).toBeLessThan(setupHtml.indexOf('data-testid="onboarding-next"'));
    expect(setupHtml).toContain('How do you want to set up Ember?');

    const instancesHtml = renderWizard({ startAtWelcome: true, initialStepOverride: 'instances' });
    expect(instancesHtml).toContain('What is an instance?');
    expect(instancesHtml).toContain('This computer');
    expect(instancesHtml).toContain('Container');
    expect(instancesHtml).toContain('Another computer');

    const providersHtml = renderWizard({ startAtWelcome: false, initialStepOverride: 'providers' });
    expect(providersHtml).toContain('aria-label="Setup steps"');
    expect(providersHtml).toContain('1. Welcome to Ember');
    expect(providersHtml).toContain('2. What is an instance?');
    expect(providersHtml).toContain('3. Setup choice');
    expect(providersHtml).toContain('4. Choose an AI provider');
    expect(providersHtml).toContain('5. Choose a default model');
    expect(providersHtml).toContain('6. Pick a workspace');
    expect(providersHtml).toContain('7. Yours to use');
    // Side steps show titles only, without subtitles.
    expect(providersHtml).not.toContain('Say hello to your bots');
    expect(providersHtml).not.toContain('Sign in or add an API key');
  });

  test('stacks step pills above content below 768px with tightened mobile padding instead of a 260px sidebar squeeze', () => {
    const html = renderWizard({ startAtWelcome: false, initialStepOverride: 'providers' });

    // Outer split stacks vertically on mobile and becomes two columns only from md (768px) upward.
    expect(html).toContain('flex min-h-0 flex-1 flex-col md:flex-row');

    // Step list becomes a horizontal scrollable pill strip on mobile and a 240px/260px sidebar on md/lg.
    expect(html).toMatch(/<ol[^>]*w-full[^>]*overflow-x-auto[^>]*border-b[^>]*md:w-\[240px\][^>]*md:border-r[^>]*md:border-b-0[^>]*lg:w-\[260px\]/);

    // Side step list renders clean titles without subtitles.
    expect(html).not.toContain('Choose a folder for your bots');

    // Scrollable step body tightens horizontal padding to px-4 on mobile (343px+ at 375px viewport) and md:px-8 on desktop.
    expect(html).toContain('min-h-0 flex-1 overflow-y-auto px-4 py-5 md:px-8 md:py-7');
  });

  test('Setup choice offers container (Safe, recommended), direct local (Some Risk), and remote options', () => {
    const originalEmber = (globalThis as { window?: { ember?: unknown } }).window?.ember;
    const htmlWithContainers = withMockWindow(() => {
      const win = (globalThis as unknown as { window: { ember?: Record<string, unknown> } }).window;
      win.ember = {
        ...(win.ember ?? {}),
        capabilities: { containerManagement: true },
        createContainerKiln: async () => ({ ok: false, message: '' }),
      };
      return renderToStaticMarkup(
        <OnboardingWizard
          open
          startAtWelcome={false}
          initialStepOverride="setup"
          state={baseState}
          modelsByInstance={{ local: { models: [] } }}
          instanceDefaults={{}}
          localProblem={null}
          instances={[openchamberInstance]}
          endpoints={[endpoint]}
          onDismiss={() => {}}
          onRetryLocal={async () => {}}
          onRefreshInstances={() => {}}
          onRefreshModels={() => {}}
          onChange={async () => ({ ok: true })}
          onStartAgent={async () => {}}
        />
      );
    });
    if ((globalThis as { window?: { ember?: unknown } }).window) {
      (globalThis as { window?: { ember?: unknown } }).window!.ember = originalEmber;
    }

    expect(htmlWithContainers).toContain('How do you want to set up Ember?');
    expect(htmlWithContainers.match(/name="computer-role"/g)).toHaveLength(3);
    expect(htmlWithContainers).toContain('Work in a container on this computer.');
    expect(htmlWithContainers).toContain('>Safe<');
    expect(htmlWithContainers).toContain('Work directly on this computer.');
    expect(htmlWithContainers).toContain('>Some Risk<');
    expect(htmlWithContainers).toContain('Connect to Ember on another computer.');
    expect(htmlWithContainers).toContain('>Advanced<');
    expect(htmlWithContainers).toContain('data-testid="setup-role-explanation"');
    expect(htmlWithContainers).toContain('Recommended for new users — we’ll set everything up for you.');
    expect(htmlWithContainers).toContain('isolated sandbox');
    expect(htmlWithContainers.indexOf('data-testid="setup-role-explanation"')).toBeGreaterThan(
      htmlWithContainers.indexOf('Connect to Ember on another computer.')
    );
    expect(htmlWithContainers).toMatch(/<input type="radio"[^>]*name="computer-role"[^>]*checked=""/);
    expect(htmlWithContainers).not.toContain('What are Kilns?');

    // Without containerManagement capability, Setup choice falls back cleanly to 2 options and explains direct local risks.
    const htmlWithoutContainers = renderWizard({ startAtWelcome: false, initialStepOverride: 'setup' });
    expect(htmlWithoutContainers.match(/name="computer-role"/g)).toHaveLength(2);
    expect(htmlWithoutContainers).toContain('Work directly on this computer.');
    expect(htmlWithoutContainers).toContain('Connect to Ember on another computer.');
    expect(htmlWithoutContainers).toContain('Direct access to your computer, with real trade-offs.');
  });

  test('styles #onboarding-default-model as the single default-model summary on Choose a default model', () => {
    const defaults: Record<string, InstanceDefaults> = {
      local: { model: { providerID: 'anthropic', modelID: 'claude-sonnet-4-5' } },
      'pi:local': { model: { providerID: 'anthropic', modelID: 'claude-sonnet-4-5' } },
    };

    const modelHtml = renderWizard({
      startAtWelcome: false,
      initialStepOverride: 'model',
      state: { ...baseState, targetInstanceId: 'local' },
      instances: [openchamberInstance, piInstance],
      instanceDefaults: defaults,
    });

    expect(modelHtml).toContain('Choose a default model');
    expect(modelHtml).toContain('Change model');
    expect(modelHtml).not.toContain('New chats default to');

    // Standalone Settings -> Providers keeps its default-model summary line intact.
    const settingsHtml = withMockWindow(() =>
      renderToStaticMarkup(
        <ProvidersSettings
          endpoints={[endpoint]}
          instances={[piInstance]}
          instanceDefaults={defaults}
        />
      )
    );
    expect(settingsHtml).toContain('New chats default to anthropic/claude-sonnet-4-5.');
  });

  test('disconnected setup offers local recovery or a remote connection', () => {
    const disconnected: OnboardingState = {
      localReady: false,
      loadedSessionLists: [],
      remoteReady: false,
      targetInstanceId: null,
    };

    const connectionHtml = renderWizard({
      startAtWelcome: false,
      state: disconnected,
      instances: [],
      endpoints: [],
      models: [],
    });
    expect(connectionHtml).toContain('Local engine is not ready yet');
    expect(connectionHtml).toContain('Ember’s local engine isn’t answering yet');
    expect(connectionHtml).toContain('Retry');

    const providersHtml = renderWizard({
      startAtWelcome: false,
      initialStepOverride: 'providers',
      state: disconnected,
      instances: [],
      endpoints: [],
      models: [],
    });
    expect(providersHtml).toContain('data-testid="onboarding-providers-disconnected"');
    expect(providersHtml).toContain('Connect a Kiln first');
    expect(providersHtml).not.toContain('Open OpenCode');

    const firstAgentHtml = renderWizard({
      startAtWelcome: false,
      initialStepOverride: 'first-agent',
      state: disconnected,
      instances: [],
      endpoints: [],
      models: [],
    });
    expect(firstAgentHtml).toContain('data-testid="onboarding-first-bot-disconnected"');
    expect(firstAgentHtml).toContain('Where to run Kiln');
    expect(firstAgentHtml).toContain('Connect a Kiln first');
    expect(firstAgentHtml).not.toContain('>Continue<');
  });

  test('providers step disables Next with clear guidance until a provider is added and tested', () => {
    const emptyProvidersHtml = renderWizard({
      startAtWelcome: false,
      initialStepOverride: 'providers',
      models: [],
    });
    expect(emptyProvidersHtml).toContain('Please add a provider to continue.');
    expect(emptyProvidersHtml).toMatch(/<button[^>]*disabled=""[^>]*data-testid="onboarding-next"/);

    const untestedLocalModelHtml = renderWizard({
      startAtWelcome: false,
      initialStepOverride: 'providers',
      models: [
        {
          id: 'llama3.2:3b',
          name: 'llama3.2:3b',
          providerID: 'ollama',
          providerName: 'Ollama',
        },
      ],
    });
    expect(untestedLocalModelHtml).toContain('Please test a provider to continue.');
    expect(untestedLocalModelHtml).toMatch(/<button[^>]*disabled=""[^>]*data-testid="onboarding-next"/);
  });
});
