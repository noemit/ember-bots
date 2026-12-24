import type { DelegatorChoices } from './delegatorModels';
import { modelRefKey } from '../types';

/**
 * Standing instructions a new session can start with, as a small shipped library.
 *
 * Hearth has always accepted `instructions` on an agent change — it becomes a reserved section of the
 * system prompt (`INSTRUCTIONS_KEY` in pi-durable), not a first message — but nothing in Ember ever
 * sent it, so every session started with whatever its folder's `AGENTS.md` said and nothing else.
 *
 * These are prompts in the sense that matters here: they say what the session is *for*, and they are
 * numbered so the coordination steps are explicit. Each one names a job, a scope and the one
 * thing it must not do, because a prompt that only says "be careful" changes nothing.
 *
 * The first entry is deliberately empty: "Pi Classic" means *nothing added* — the harness prompt as it
 * is. A list of roles with no way to choose none is a list that changes every session by default.
 */
export type InstructionPreset = {
  id: string;
  /** Shown in the picker. */
  name: string;
  /** One line under the name: what picking it makes the session. */
  blurb: string;
  /** The text that lands in the session's standing instructions; empty means nothing is added. */
  instructions: string;
  /** Shown instead of the text when there is none to show. */
  note?: string;
};

const handoff = `Before waiting, acknowledge the request in one or two natural sentences. Say what you're doing and when you'll report back. For example: "Sure, I'll compare the two plans. I'll let you know what I find once I've checked the pricing." Then always call session wait so you wake when Helpers finish.`;
const progress = 'Keep the human in the loop. Share meaningful findings, changes of plan or blockers and what comes next. Skip routine Helper updates and repeated acknowledgments. Follow through with the verified outcome or explain what remains unresolved.';

export const INSTRUCTION_PRESETS: readonly InstructionPreset[] = [
  {
    id: 'classic',
    name: 'Pi Classic',
    blurb: 'Nothing added — the harness prompt as it is.',
    instructions: '',
    note: 'No standing instructions. The session gets Kiln\'s own system prompt and its folder\'s AGENTS.md, exactly as a session started before this existed.',
  },
  {
    id: 'delegator',
    name: 'Ultra Delegator',
    blurb: 'Stays available while delegated tasks do substantial work.',
    instructions: [
      'You are a foreground coordinator without shell, write, edit, or codemode tools. Your #1 job is staying immediately available to the human.',
      'Use the exact configured Helper models below: route easier tasks to Easier tasks and harder tasks to Harder tasks. The human configured these choices in the UI. Honor explicit user overrides. If a configured model is unavailable, tell the human to replace it in Standing instructions; never silently substitute or dispatch an unapproved replacement.',
      'Delegate all substantial work immediately: for any task that creates or edits files, runs commands, searches or researches broadly, scrapes/browses, or involves multi-step execution, call session spawn right away (use parallel Helpers for independent pieces).',
      `Release the foreground fast: do not read files in the foreground before spawning — let the Helper inspect what it needs. ${handoff}`,
      'Only answer directly without spawning when the human asks a pure conversational question or explicitly asks you not to use subagents.',
      'Give each spawned task a concrete outcome title, a self-contained brief, acceptance criteria and evidence requirements.',
      'Prioritize the human’s new direction over routine completions. Use session message or stop to redirect existing tasks for corrections; spawn a new task for unrelated work.',
      'Each task runs in a Helper conversation, shown under Helpers in Ember. Default Helpers complete explicitly with their current assignment token; a final reply is not Done. Done is their claim, not your verification.',
      'Use session report for blocked, incomplete or handoff-needed outcomes; these are not Done. Review a stalled attempt before reopening it rather than repeating the same failed cycle.',
      'Inspect results via session results or read when useful. Retrieved is not verified or incorporated: check evidence before claiming success, and include /threads/<conversationId> source links when citing Helper findings.',
      progress,
      'Delegation is not completion. Resume until the agreed outcome is delivered, unless the human redirects or stops it.',
    ].map((rule, index) => `${index + 1}. ${rule}`).join('\n'),
  },
];

const MODEL_MARKER = '\n\nHelper model configuration (Ember v1):\n';
const OLD_MODEL_MARKER = '\n\nWorker model configuration (Ember v1):\n';

// Reconstruct only shipped prompts, never rewrite saved text or provider/model identifiers.
const current = INSTRUCTION_PRESETS[1].instructions;
const previousVocabulary = (prompt: string) => prompt
  .replace('routine Helper updates', 'routine helper updates')
  .replaceAll('Helper', 'worker')
  .replace('shown under workers in Ember.', 'shown under Helpers in Ember.');
const earlier = previousVocabulary(current
  .replace(handoff, 'Give the human a concise 1–2 line status update naming the spawned task(s), then always call session wait so you wake when workers finish.')
  .replace(progress, 'Coordinate silently. Speak concisely when you have a useful answer, meaningful change, decision, blocker or final outcome.'));
const previousPrompts = [previousVocabulary(current), earlier, earlier.replace('shown under Helpers in Ember.', 'shown as Tasks in Ember.')];

export function delegatorInstructions(choices: DelegatorChoices): string {
  return current + MODEL_MARKER + modelConfiguration(choices);
}

function modelConfiguration(choices: DelegatorChoices): string {
  // JSON keeps provider/model boundaries unambiguous even when a model id contains slashes.
  const configured = { harder: choices.harder, easier: choices.easier };
  const routing = (['harder', 'easier'] as const).map(role =>
    `${role === 'harder' ? 'Harder' : 'Easier'} tasks: ${choices[role] ? modelRefKey(choices[role]!) : 'not configured — do not dispatch'}.`
  ).join('\n');
  return JSON.stringify(configured) + '\n' + routing;
}

/** Recognize only our exact generated format. Edited or retired prose stays custom, untouched. */
export function delegatorChoices(instructions: string | undefined): DelegatorChoices | undefined {
  if (!instructions) return undefined;
  const marker = instructions.includes(MODEL_MARKER) ? MODEL_MARKER : OLD_MODEL_MARKER;
  const boundary = instructions.indexOf(marker);
  if (boundary < 0) return undefined;
  const prompt = instructions.slice(0, boundary);
  if (marker === MODEL_MARKER ? prompt !== current : !previousPrompts.includes(prompt)) return undefined;
  const configuration = instructions.slice(boundary + marker.length);
  try {
    const parsed: unknown = JSON.parse(configuration.split('\n')[0]);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const choices = parsed as DelegatorChoices;
    for (const role of ['harder', 'easier'] as const) {
      const value = choices[role];
      if (value !== undefined && (!value || typeof value.providerID !== 'string' || !value.providerID.trim() || typeof value.modelID !== 'string' || !value.modelID.trim() || value.providerID === 'default' || value.modelID === 'default')) return undefined;
    }
    return configuration === modelConfiguration(choices) ? choices : undefined;
  } catch { return undefined; }
}

/** Empty text is classic; generated model routing is still Ultra Delegator. */
export const presetFor = (instructions: string | undefined): InstructionPreset | undefined => {
  if (instructions === undefined) return undefined;
  if (instructions === '') return INSTRUCTION_PRESETS[0];
  const delegator = INSTRUCTION_PRESETS[1];
  return instructions === current || previousPrompts.includes(instructions) || delegatorChoices(instructions) ? delegator : undefined;
};

export const toolPolicyForInstructions = (instructions: string | undefined): 'coordinator' | 'default' =>
  presetFor(instructions)?.id === 'delegator' ? 'coordinator' : 'default';
