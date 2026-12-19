import { describe, expect, test } from 'bun:test';
import {
  connectedRemote,
  onboardingModelReady,
  FREE_MODEL_TIP,
  firstIncompleteStep,
  setupComplete,
  needsOnboarding,
  stepStates,
  stepsFor,
  workspaceHint,
  type OnboardingState,
} from '../src/lib/onboarding';

/**
 * First-run decisions.
 *
 * The wizard's whole job is to appear for the right people and then get out of the way, so these
 * test the two failures that actually cost something: showing up for someone who is set up, and
 * staying shut for someone whose local instance is broken but who has remotes configured.
 */

const world = (over: Partial<OnboardingState> = {}): OnboardingState => ({
  localReady: false,
  loadedSessionLists: [],
  remoteReady: false,
  targetInstanceId: null,
  ...over,
});

describe('needsOnboarding', () => {
  test('a fresh install with nothing running is onboarded', () => {
    expect(needsOnboarding(world(), null)).toBe(true);
  });

  test('a working local harness means no wizard, even with no remotes', () => {
    expect(needsOnboarding(world({ localReady: true }), null)).toBe(false);
  });

  test('a working remote means no wizard: that person is already set up', () => {
    expect(needsOnboarding(world({ remoteReady: true }), null)).toBe(false);
  });

  test('a broken local with a configured remote still runs — this was the motivating case', () => {
    // The owner's settings.json: pi:heliograph configured, local harness installed but not listed.
    expect(needsOnboarding(world({ remoteReady: false }), null)).toBe(true);
  });

  test('a dismissal sticks, whatever the state', () => {
    expect(needsOnboarding(world(), Date.now())).toBe(false);
    expect(needsOnboarding(world(), 1)).toBe(false);
  });

  test('a dismissal of 0 is not a dismissal', () => {
    expect(needsOnboarding(world(), 0)).toBe(true);
  });
});

describe('which steps to draw', () => {
  test('local setup skips connection when the included Kiln is ready', () => {
    const steps = stepsFor(world({ localReady: true }));
    expect(steps.map((step) => step.id)).toEqual(['welcome', 'providers', 'first-agent', 'privacy']);
  });

  test('a failed local keeps the connection step', () => {
    const steps = stepsFor(world());
    expect(steps.map((step) => step.id)).toContain('connection');
  });

  test('only supported desktop installs offer the optional updates step', () => {
    const remote = world({ remoteReady: true });
    expect(stepsFor(remote, false).some(step => step.id === 'updates')).toBe(false);
    expect(stepsFor(remote, true, 'remote').map(step => step.id)).toEqual(['welcome', 'connection', 'updates', 'privacy']);
    expect(stepsFor(world({ localReady: true }), true).map(step => step.id)).toEqual(['welcome', 'providers', 'first-agent', 'updates', 'privacy']);
  });

  test('only the connection step blocks', () => {
    expect(stepsFor(world(), true).filter((step) => step.blocking).map((step) => step.id)).toEqual(['connection']);
  });

  test('remote setup always asks which computer, never for a local token, provider or workspace', () => {
    for (const localReady of [false, true]) {
      expect(stepsFor(world({ localReady, remoteReady: true }), false, 'remote').map(step => step.id))
        .toEqual(['welcome', 'connection', 'privacy']);
    }
  });
});

describe('the step list ticks', () => {
  test('a failed connection is the only step that can report a fault', () => {
    const states = stepStates(world(), 'Kiln did not answer on 127.0.0.1:3002');
    expect(states.connection).toEqual({ kind: 'failed', problem: 'Kiln did not answer on 127.0.0.1:3002' });
    // Not configured yet is `pending`, which is not the same word as `failed`.
    expect(states.providers).toEqual({ kind: 'pending' });
  });

  test('a pending connection says pending, not failed', () => {
    expect(stepStates(world()).connection).toEqual({ kind: 'pending' });
  });

  test('only the chosen connection can tick the step', () => {
    expect(stepStates(world({ localReady: true, remoteReady: true })).connection.kind).toBe('pending');
    expect(stepStates(world({ targetInstanceId: 'pi:tower' })).connection.kind).toBe('done');
  });
});

describe('where it opens and how it ends', () => {
  test('a failed connection opens on the connection step', () => {
    expect(firstIncompleteStep(world())).toBe('connection');
  });

  test('a connected install opens on the provider step: nothing to fix first', () => {
    expect(firstIncompleteStep(world({ localReady: true, targetInstanceId: 'pi:local' }))).toBe('providers');
  });

  test('a remote must match its saved endpoint, not an old address, bundled alias or another healthy host', () => {
    const endpoint = { id: 'pi:tower', label: 'Tower', url: 'https://tower.example', token: 'fixture' };
    const instance = { ...endpoint, status: 'ready', kind: 'pi', attachable: true } as const;
    const check = (change: Partial<typeof instance> & { bundledKiln?: true }) =>
      connectedRemote(endpoint.id, [endpoint], [{ ...instance, ...change }]);
    expect(check({})).toEqual(instance);
    expect(check({ bundledKiln: true })).toBeUndefined();
    expect(check({ url: 'https://old.example' })).toBeUndefined();
    expect(check({ id: 'pi:other' })).toBeUndefined();
    expect(connectedRemote(endpoint.id, [], [instance])).toBeUndefined();
    expect(connectedRemote(endpoint.id, [endpoint], [{ ...instance, status: 'checking' }])).toBeUndefined();
  });
});

describe('workspaceHint', () => {
  test('names the container mount when that is where sessions will land', () => {
    expect(workspaceHint('/workspace')).toContain('/workspace');
    expect(workspaceHint('/workspace')).toContain('container');
  });

  test('names a home workspace otherwise, and admits it can be changed', () => {
    const hint = workspaceHint('/Users/noemi/workspace');
    expect(hint).toContain('/Users/noemi/workspace');
    expect(hint).toContain('anywhere');
  });

  test('says what a project is even before anyone knows the root', () => {
    expect(workspaceHint(null)).toContain('project');
  });
});


test('a new installation keeps onboarding when bundled Kiln is healthy, until explicitly dismissed', () => {
  const ready = world({ localReady: true });
  expect(needsOnboarding(ready, undefined, 123)).toBe(true);
  expect(needsOnboarding(ready, 456, 123)).toBe(false);
  expect(needsOnboarding(ready, undefined)).toBe(false);
});

describe('explicit onboarding model choice', () => {
  test('a catalogue and backend default alone do not select a model', () => {
    expect(onboardingModelReady(undefined, offeredModels)).toBe(false);
    expect(onboardingModelReady({ providerID: 'opencode', modelID: 'glm-5.3-flash' }, offeredModels)).toBe(false);
    expect(onboardingModelReady(offeredModels[0], [])).toBe(false);
  });
  test('accepts only the saved model offered by this instance', () => {
    expect(onboardingModelReady(offeredModels[0], offeredModels)).toBe(true);
    expect(onboardingModelReady({ providerID: 'other', modelID: 'chosen' }, offeredModels)).toBe(false);
  });
  test('the optional tip describes the key flow and qualifies free availability', () => {
    expect(FREE_MODEL_TIP).toMatch(/OpenRouter API key.*paste.*Save/);
    expect(FREE_MODEL_TIP).toMatch(/:free.*limits.*availability/i);
    expect(FREE_MODEL_TIP).toMatch(/OpenCode.*require/i);
    expect(FREE_MODEL_TIP).not.toMatch(/!|undefined|null|OAuth/);
  });
  test('local setup requires both choices; a connected client needs neither', () => {
    expect(setupComplete('local', true, false, true)).toBe(false);
    expect(setupComplete('local', true, true, false)).toBe(false);
    expect(setupComplete('local', true, true, true)).toBe(true);
    expect(setupComplete('remote', true, false, false)).toBe(true);
    expect(setupComplete('remote', false, true, true)).toBe(false);
  });
});

const offeredModels = [{ providerID: 'provider', modelID: 'chosen' }] as import('../src/types').ModelOption[];
