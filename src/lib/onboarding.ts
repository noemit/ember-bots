import { modelRefKey, type Instance, type ModelRef, type ModelOption, type PiEndpoint } from '../types';

/**
 * First-run onboarding: which steps exist, which are blocked, and what "set up" means.
 *
 * Pure on purpose. The wizard is the one screen that has to work when *nothing* is working — no
 * instance, no models, no network — which is also the hardest state to reproduce, so the decisions
 * live here and are tested directly rather than through a component.
 *
 * The shape is **adaptive**, not linear: a person with one computer should not be walked through
 * container instructions, and a person whose local harness failed is exactly who needs them.
 */

/** The steps, in the order they are drawn when every one applies. */
export type OnboardingStepId = 'welcome' | 'instances' | 'setup' | 'connection' | 'hosts' | 'providers' | 'model' | 'first-agent' | 'updates' | 'privacy';

export type OnboardingSetupRole = 'container' | 'local' | 'remote';

export type OnboardingStep = {
  id: OnboardingStepId;
  title: string;
  /** One line in the step list, so the rail reads as a plan rather than a set of tabs. */
  summary: string;
  /**
   * A step that cannot be skipped because nothing after it would work. Only `connection` is
   * blocking: without a host there is no provider screen to show and no agent to start.
   */
  blocking?: boolean;
};

export const ONBOARDING_STEPS: readonly OnboardingStep[] = [
  { id: 'welcome', title: 'Welcome to Ember', summary: 'Say hello to your bots' },
  { id: 'instances', title: 'What is an instance?', summary: 'Where your bots run' },
  { id: 'setup', title: 'Setup choice', summary: 'How you’ll set up Ember' },
  { id: 'connection', title: 'Connect to Ember', summary: 'Use a computer or container where your bots run', blocking: true },
  { id: 'hosts', title: 'Your computers', summary: 'Name your sandbox and local setup' },
  { id: 'providers', title: 'Choose an AI provider', summary: 'Sign in or add an API key' },
  { id: 'model', title: 'Choose a default model', summary: 'Pick the model new bots start with' },
  { id: 'first-agent', title: 'Pick a workspace', summary: 'Choose a folder for your bots' },
  { id: 'updates', title: 'Update checks', summary: 'Choose whether Ember checks for updates' },
  { id: 'privacy', title: 'Yours to use', summary: 'Privacy, people and support' },
];

/** Top popular AI providers shown first during onboarding when none are configured yet. */
export const POPULAR_PROVIDER_IDS = ['openai-codex', 'vercel-token-pass', 'anthropic', 'openai', 'google'] as const;

export const selectPopularProviders = <T extends { id: string }>(catalog: readonly T[], count = 5): T[] => {
  const byId = new Map(catalog.map((provider) => [provider.id, provider]));
  const picked: T[] = [];
  const seen = new Set<string>();
  for (const id of POPULAR_PROVIDER_IDS) {
    const match = byId.get(id);
    if (match && !seen.has(match.id)) {
      picked.push(match);
      seen.add(match.id);
    }
    if (picked.length >= count) return picked;
  }
  for (const provider of catalog) {
    if (!seen.has(provider.id)) {
      picked.push(provider);
      seen.add(provider.id);
    }
    if (picked.length >= count) break;
  }
  return picked;
};

/** What the wizard knows about the world when it decides what to show. */
export type OnboardingState = {
  /** A harness on this machine is answering and its token is readable. */
  localReady: boolean;
  /** Another host (an endpoint or an OpenChamber instance) answered. */
  remoteReady: boolean;
  /** An empty list is a valid answer. A missing list is still loading. */
  loadedSessionLists: string[];
  /** The instance the provider step should talk to; null when there is nothing to configure. */
  targetInstanceId: string | null;
};

/**
 * Whether the wizard should appear at all.
 *
 * A marked fresh install keeps the guide until dismissal: a healthy Kiln still needs a provider.
 * For older installs the rule is **no functioning local instance, and nothing else working either** — not "first
 * launch", and not "no sessions". Two reasons:
 *
 * - A person with a working container and no local harness is set up. Interrupting them with a
 *   guide to hardware they deliberately are not running is the wizard being wrong, not helpful.
 * - A person whose `local` is broken *is* a first-run user in every way that matters, even if their
 *   settings file holds ten remote endpoints. That was the state that motivated this: a settings
 *   file with one remote endpoint, a Kiln installed on the machine, and no local row anywhere.
 */
export const needsOnboarding = (state: OnboardingState, dismissedAt: number | null | undefined, startedAt?: number): boolean => {
  if (dismissedAt) return false;
  if (startedAt) return true;
  return !state.localReady && !state.remoteReady;
};

export const isLocalKiln = (instance: Instance): boolean =>
  instance.id === 'pi:local' || instance.bundledKiln === true;

/** Only the selected, saved Kiln may satisfy the connection step, never the bundled one. */
export const connectedRemote = (id: string | undefined, endpoints: PiEndpoint[], instances: Instance[]) => {
  const endpoint = endpoints.find(entry => entry.id === id);
  return endpoint && instances.find(instance =>
    instance.id === endpoint.id && instance.url === endpoint.url && !isLocalKiln(instance) &&
    instance.kind === 'pi' && instance.status === 'ready' && instance.attachable
  );
};

export const stepsFor = (
  state: OnboardingState,
  supportsUpdateChecks = false,
  role: OnboardingSetupRole = 'local'
): OnboardingStep[] =>
  ONBOARDING_STEPS.filter((step) => {
    if (step.id === 'updates' && !supportsUpdateChecks) return false;
    if (step.id === 'connection') return role === 'remote' || role === 'container' || !state.localReady;
    if (step.id === 'hosts') return role === 'container';
    if (step.id === 'providers' || step.id === 'model') return role !== 'remote';
    if (step.id === 'first-agent') return role === 'local';
    return true;
  }).map((step) => {
    if (step.id !== 'connection') return step;
    if (role === 'container') {
      return { ...step, title: 'Set up a container', summary: 'Create a container for your bots' };
    }
    if (role === 'local') {
      return { ...step, title: 'Check this computer', summary: 'Retry the included Kiln or connect elsewhere' };
    }
    return step;
  });

/** What a step reports about itself, shown as the tick in the list. */
export type StepDone =
  | { kind: 'done' }
  | { kind: 'pending' }
  | { kind: 'skipped' }
  | { kind: 'failed'; problem: string };

/**
 * The step list's ticks.
 *
 * `connection` is the only step whose failure changes what the rest of the list means, so it is the
 * only one that can be `failed` — everywhere else, "not configured yet" is the normal state and
 * `pending` is the honest word.
 */
export const stepStates = (state: OnboardingState, problem?: string | null): Record<OnboardingStepId, StepDone> => ({
  welcome: { kind: 'done' },
  instances: { kind: 'done' },
  setup: { kind: 'done' },
  connection: state.targetInstanceId ? { kind: 'done' } : problem ? { kind: 'failed', problem } : { kind: 'pending' },
  hosts: { kind: 'pending' },
  providers: { kind: 'pending' },
  model: { kind: 'pending' },
  'first-agent': { kind: 'pending' },
  updates: { kind: 'pending' },
  privacy: { kind: 'pending' },
});

/** Where the wizard opens: the first step that is not already satisfied. */
export const firstIncompleteStep = (state: OnboardingState): OnboardingStepId =>
  state.targetInstanceId ? 'providers' : 'connection';

/**
 * The sentence under the folder field on the last step.
 *
 * Kept here rather than in the component because it is the one piece of copy in the wizard that
 * states a fact about the install (`/workspace` on a container, `~/workspace` elsewhere) and it has
 * to read the same wherever it appears.
 */
export const workspaceHint = (root: string | null): string => {
  if (!root) return 'Each folder in here is a project — a place a bot can read, write and run things.';
  if (root === '/workspace') {
    return 'Each folder in here is a project. On this computer the default is /workspace, the container mount.';
  }
  return `Each folder in here is a project. The default is ${root}; you can point it anywhere.`;
};

/** A host fallback is not a person's choice; require a saved, currently offered model. */
export const onboardingModelReady = (model: ModelRef | undefined, models: ModelOption[]): boolean =>
  Boolean(model && models.some((entry) => modelRefKey(entry) === modelRefKey(model)));

export const setupComplete = (role: OnboardingSetupRole, connected: boolean, modelReady: boolean, workspaceReady: boolean): boolean =>
  connected && (role === 'remote' || (role === 'container' ? modelReady : modelReady && workspaceReady));

export const FREE_MODEL_TIP = 'Create an OpenRouter API key, find OpenRouter below, paste the key and select Save key. Choose a model ending in :free. Request limits apply and availability can change. OpenCode’s free chat models require the OpenCode app.';
