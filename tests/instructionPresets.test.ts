import { describe, expect, test } from 'bun:test';
import { INSTRUCTION_PRESETS, presetFor, delegatorInstructions, delegatorChoices, toolPolicyForInstructions } from '../src/lib/instructionPresets';
import retired from './fixtures/retiredInstructionTexts.json';

const text = INSTRUCTION_PRESETS[1].instructions;
describe('standing instruction presets', () => {
  test('only classic and delegator are shipped prompts, with stable ids', () => {
    expect(INSTRUCTION_PRESETS.map(({ id, name }) => ({ id, name }))).toEqual([
      { id: 'classic', name: 'Pi Classic' },
      { id: 'delegator', name: 'Ultra Delegator' },
    ]);
    expect(INSTRUCTION_PRESETS[0].instructions).toBe('');
    expect(presetFor('')).toBe(INSTRUCTION_PRESETS[0]);
    expect(presetFor(text)).toBe(INSTRUCTION_PRESETS[1]);
    expect(presetFor(undefined)).toBeUndefined();
  });

  test('arbitrary and retired saved texts remain custom, not reinterpreted as new presets', () => {
    for (const instructions of [...retired.map(p => p.instructions), '  My own instructions\n']) {
      expect(presetFor(instructions)).toBeUndefined();
    }
  });

  test('generated prompts route exact configured identities without asking for approval', () => {
    const choices = { harder: { providerID: 'provider-a', modelID: 'family/hard' }, easier: { providerID: 'provider-b', modelID: 'small' } };
    const generated = delegatorInstructions(choices);
    expect(delegatorChoices(generated)).toEqual(choices);
    expect(presetFor(generated)?.id).toBe('delegator');
    expect(generated).toContain('Harder tasks: provider-a/family/hard');
    expect(generated).toContain('Easier tasks: provider-b/small');
    expect(generated).toMatch(/route easier tasks.*harder tasks/);
    expect(generated).toContain('Helper model configuration');
    expect(generated).not.toMatch(/\bworkers?\b/i);
    expect(generated).not.toMatch(/ask.*confirm|wait for.*approval|silence|session models/i);
    expect(generated).toMatch(/unavailable.*replace it in Standing instructions.*never silently substitute/);
    expect(presetFor(generated + ' My changes')).toBeUndefined();
    expect(delegatorChoices(delegatorInstructions({}))).toEqual({});
    text.split('\n').forEach((line, i) => expect(line.startsWith(`${i + 1}. `)).toBe(true));
    expect(text.length).toBeLessThan(3500);
  });

  test('the Helpers rename preserves existing Ultra Delegator models and policy, not edited prose', () => {
    const choices = { harder: { providerID: 'Helper', modelID: 'worker/Helper' } };
    const previous = text
      .replace('Helper models', 'worker models')
      .replace('parallel Helpers', 'parallel workers')
      .replace('the Helper inspect', 'the worker inspect')
      .replace('Helpers finish', 'workers finish')
      .replace('Helper conversation', 'worker conversation')
      .replace('Default Helpers', 'Default workers')
      .replace('Helper findings', 'worker findings')
      .replace('routine Helper updates', 'routine helper updates');
    const earlier = previous
      .replace(/Before waiting,.*/, 'Give the human a concise 1–2 line status update naming the spawned task(s), then always call session wait so you wake when workers finish.')
      .replace(/Keep the human in the loop.*/, 'Coordinate silently. Speak concisely when you have a useful answer, meaningful change, decision, blocker or final outcome.');
    for (const oldText of [previous, earlier, earlier.replace('shown under Helpers in Ember.', 'shown as Tasks in Ember.')]) {
      const saved = delegatorInstructions(choices).replace(text, oldText).replace('Helper model configuration', 'Worker model configuration');
      expect(toolPolicyForInstructions(oldText)).toBe('coordinator');
      expect(toolPolicyForInstructions(saved)).toBe('coordinator');
      expect(delegatorChoices(saved)).toEqual(choices);
      expect(presetFor(saved + ' Custom text')).toBeUndefined();
      expect(presetFor(saved.replace('parallel workers', 'parallel Helpers'))).toBeUndefined();
    }
  });

  test('coordination keeps durable continuation, explicit completion and evidence rules', () => {
    expect(text).toMatch(/always call session wait/);
    expect(text).toMatch(/without shell, write, edit, or codemode tools/);
    expect(text).toMatch(/self-contained brief, acceptance criteria and evidence/);
    expect(text).toMatch(/assignment token.*final reply is not Done/);
    expect(text).toMatch(/claim, not your verification/);
    expect(text).toMatch(/Retrieved is not verified or incorporated.*check evidence/);
    expect(text).toContain('/threads/<conversationId>');
    expect(text).toMatch(/acknowledge.*what you're doing.*when you'll report back.*session wait/);
    expect(text).toMatch(/meaningful findings.*blockers.*Skip routine Helper updates.*verified outcome/);
    expect(text).not.toMatch(/Coordinate silently/);
    expect(text).toMatch(/answer directly without spawning/);
    expect(text).toMatch(/report.*incomplete.*not Done/);
    expect(text).toMatch(/stalled attempt.*reopening/);
    expect(text).toMatch(/corrections.*spawn a new task for unrelated work/);
    expect(text).toMatch(/Resume until the agreed outcome is delivered/);
  });
});
