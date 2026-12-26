// Shared with Ember's editor. Only these options may cross into a model request:
// pi-ai applies sampling parameters last, so an arbitrary map could replace messages or tools.
export const samplingFields = {
  temperature: { label: "Temperature", min: 0, max: 2 },
  top_p: { label: "Top P", min: 0, max: 1 },
  top_k: { label: "Top K", min: 0, max: Number.MAX_SAFE_INTEGER },
  min_p: { label: "Min P", min: 0, max: 1 },
  frequency_penalty: { label: "Frequency penalty", min: -2, max: 2 },
  presence_penalty: { label: "Presence penalty", min: -2, max: 2 },
};
export const priceFields = { input: "Input", output: "Output", cacheRead: "Cache read", cacheWrite: "Cache write" };
export const thinkingFormats = {
  openai: "OpenAI (reasoning_effort)",
  "chat-template": "Chat template (enable_thinking)",
  "qwen-chat-template": "Qwen template (preserve thinking)",
  qwen: "Qwen (enable_thinking)",
  deepseek: "DeepSeek (thinking.type)",
  zai: "Z.ai (thinking.type)",
  "string-thinking": "Thinking as a string",
  openrouter: "OpenRouter (reasoning.effort)",
  together: "Together (reasoning.enabled)",
};
export const compatibilityFlags = {
  supportsUsageInStreaming: "Request token usage while streaming",
  supportsFinishReason: "Require a finish reason at the end of the stream",
  supportsStore: "Send store: false to opt out of response storage",
  supportsStrictMode: "Include the strict field in tool definitions",
  requiresToolResultName: "Include the tool name in each result",
  requiresAssistantAfterToolResult: "Insert an assistant message between tool results and user messages",
  requiresNonNullAssistantContent: "Include an empty text field for tool calls without a message",
  requiresToolsWithToolHistory: "Include an empty tool list when only earlier messages used tools",
  requiresThinkingAsText: "Replay thinking as text",
};
export type CustomModelAdvanced = {
  name?: string;
  maxTokensField?: "max_tokens" | "max_completion_tokens";
  thinkingFormat?: keyof typeof thinkingFormats;
  supportsDeveloperRole?: boolean;
  supportsReasoningEffort?: boolean;
  requiresReasoningContentOnAssistantMessages?: boolean;
  samplingParams?: Partial<Record<keyof typeof samplingFields, number>>;
  cost?: Partial<Record<keyof typeof priceFields, number>>;
} & Partial<Record<keyof typeof compatibilityFlags, boolean>>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

export function validateAdvanced(value: unknown): CustomModelAdvanced {
  const invalid = "Kiln does not recognize an advanced model setting. Reset advanced settings for this model and try again.";
  if (!isRecord(value)) throw new Error(invalid);
  const result: CustomModelAdvanced = {};
  for (const [key, field] of Object.entries(value)) {
    if (field === undefined) continue;
    if (key === "name") {
      if (typeof field !== "string" || field.length > 100 || /[\x00-\x1f\x7f]/.test(field)) {
        throw new Error("Use a model name of up to 100 characters on one line.");
      }
      if (field.trim()) result.name = field.trim();
    } else if (key === "thinkingFormat") {
      if (typeof field !== "string" || !Object.hasOwn(thinkingFormats, field)) throw new Error(invalid);
      result.thinkingFormat = field as keyof typeof thinkingFormats;
    } else if (key === "maxTokensField") {
      if (field !== "max_tokens" && field !== "max_completion_tokens") throw new Error(invalid);
      result.maxTokensField = field;
    } else if (key === "samplingParams" || key === "cost") {
      if (!isRecord(field)) throw new Error(invalid);
      const clean: Record<string, number> = {};
      for (const [param, number] of Object.entries(field)) {
        if (number === undefined) continue;
        if (key === "cost") {
          if (!Object.hasOwn(priceFields, param)) throw new Error(invalid);
          if (typeof number !== "number" || !Number.isFinite(number) || number < 0) {
            throw new Error("Enter a price of zero or more, or leave the price empty.");
          }
        } else {
          if (!Object.hasOwn(samplingFields, param)) throw new Error(invalid);
          const { label, min, max } = samplingFields[param as keyof typeof samplingFields];
          if (typeof number !== "number" || !Number.isFinite(number) || number < min || number > max ||
              (param === "top_k" && !Number.isSafeInteger(number))) {
            throw new Error(param === "top_k" ? "Enter a whole number of zero or more for Top K." : `Enter a value from ${min} to ${max} for ${label}.`);
          }
        }
        clean[param] = number;
      }
      if (Object.keys(clean).length) result[key] = clean;
    } else if (Object.hasOwn(compatibilityFlags, key) || key === "supportsDeveloperRole" ||
               key === "supportsReasoningEffort" || key === "requiresReasoningContentOnAssistantMessages") {
      if (typeof field !== "boolean") throw new Error(invalid);
      Object.assign(result, { [key]: field });
    } else throw new Error(invalid);
  }
  return result;
}

export function modelAdvanced(value: unknown, ids: string[]) {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new Error("Use advanced settings for individual models, or reset them to use defaults.");
  const result: Record<string, CustomModelAdvanced> = Object.create(null);
  for (const id of ids) {
    if (!Object.hasOwn(value, id)) continue;
    const settings = validateAdvanced(value[id]);
    if (Object.keys(settings).length) result[id] = settings;
  }
  return Object.keys(result).length ? result : undefined;
}

export function customModelOptions(id: string, settings: CustomModelAdvanced = {}) {
  const { name, cost, samplingParams, thinkingFormat, supportsReasoningEffort, ...flags } = settings;
  const effort = thinkingFormat === "openai" || supportsReasoningEffort === true;
  const toggleOnly = !effort && thinkingFormat !== "openrouter" && thinkingFormat !== "string-thinking";
  return {
    name: name || id,
    reasoning: !!thinkingFormat,
    ...(thinkingFormat ? {
      thinkingLevelMap: { minimal: null, low: toggleOnly ? null : "low", medium: "medium", high: toggleOnly ? null : "high" },
    } : {}),
    compat: {
      supportsStore: false, supportsDeveloperRole: false, supportsStrictMode: false,
      maxTokensField: "max_tokens" as const, ...flags,
      supportsReasoningEffort: effort,
      ...(thinkingFormat ? { thinkingFormat } : {}),
      ...(thinkingFormat === "chat-template" ? { chatTemplateKwargs: { enable_thinking: { $var: "thinking.enabled" as const } } } : {}),
    },
    ...(samplingParams ? { samplingParams: { ...samplingParams } } : {}),
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, ...cost },
  };
}
