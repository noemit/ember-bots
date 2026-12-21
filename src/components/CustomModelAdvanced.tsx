import { ChevronDown } from 'lucide-react';
import {
  compatibilityFlags, priceFields, samplingFields, thinkingFormats, type CustomModelAdvanced,
} from '../../packages/kiln/src/custom-model-settings';
import { Button } from './ui/button';
import { Input } from './ui/input';

type Props = {
  modelId: string;
  value: CustomModelAdvanced;
  onChange: (next: CustomModelAdvanced) => void;
  open: boolean;
  onToggle: () => void;
  busy: boolean;
};

const selectStyle = 'h-9 w-full min-w-0 rounded-md border bg-background px-2 text-sm';
const grid = 'grid gap-2 sm:grid-cols-2';

export default function CustomModelAdvanced({ modelId, value, onChange, open, onToggle, busy }: Props) {
  const update = (patch: CustomModelAdvanced) => onChange({ ...value, ...patch });
  const format = value.thinkingFormat;
  const customized = Object.values(value).some(field => typeof field === 'object'
    ? Object.values(field).some(number => number !== undefined) : field !== undefined);
  const flag = (
    key: keyof typeof compatibilityFlags | 'supportsDeveloperRole' | 'supportsReasoningEffort',
    label: string,
  ) => {
    const fallback = key === 'supportsUsageInStreaming' || key === 'supportsFinishReason';
    return <label key={key} title={key} className="flex cursor-pointer items-start gap-2 py-1">
      <input type="checkbox" className="mt-0.5" checked={value[key] ?? fallback}
        onChange={event => update({ [key]: event.target.checked === fallback ? undefined : event.target.checked })} />
      {label}
    </label>;
  };
  return <div className="border-t pt-1 text-xs">
    <button type="button" className="flex w-full items-center gap-2 py-2 font-medium" aria-expanded={open} onClick={onToggle}>
      <ChevronDown aria-hidden className={`size-4 ${open ? '' : '-rotate-90'}`} />
      Advanced settings
      {customized ? <span className="ml-auto text-muted-foreground">Customized</span> : null}
    </button>
    {open ? <fieldset disabled={busy} className="min-w-0 space-y-3 pb-1" aria-label="Advanced model settings">
      <p className="break-words text-muted-foreground">Changes apply only to <strong>{modelId}</strong> on this server. Leave settings at their defaults unless your server needs a different format.</p>
      <div className={grid}>
        <label className="min-w-0 space-y-1">Model display name
          <Input maxLength={100} value={value.name ?? ''} placeholder={modelId} onChange={event => update({ name: event.target.value || undefined })} />
        </label>
        <label className="min-w-0 space-y-1">Output token field
          <select className={selectStyle} value={value.maxTokensField ?? 'max_tokens'}
            onChange={event => update({ maxTokensField: event.target.value === 'max_tokens' ? undefined : 'max_completion_tokens' })}>
            <option value="max_tokens">max_tokens</option>
            <option value="max_completion_tokens">max_completion_tokens</option>
          </select>
        </label>
      </div>
      <label className="block space-y-1">Thinking format
        <select className={selectStyle} value={format ?? ''} onChange={event => update({
          thinkingFormat: (event.target.value || undefined) as CustomModelAdvanced['thinkingFormat'],
          supportsReasoningEffort: undefined,
          ...(!event.target.value ? { supportsDeveloperRole: undefined, requiresReasoningContentOnAssistantMessages: undefined } : {}),
        })}>
          <option value="">No thinking controls</option>
          {Object.entries(thinkingFormats).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      {format ? <div>
        <p className="mb-1 text-muted-foreground">Choose the thinking level in the chat. This setting tells Kiln how to send it.</p>
        {['qwen', 'deepseek', 'zai', 'together'].includes(format) ? flag('supportsReasoningEffort', 'Also send reasoning_effort') : null}
        {flag('supportsDeveloperRole', 'Send instructions as developer instead of system')}
        <label className="mt-1 block space-y-1">Thinking in previous replies
          <select className={selectStyle} value={String(value.requiresReasoningContentOnAssistantMessages ?? 'auto')}
            onChange={event => update({ requiresReasoningContentOnAssistantMessages: event.target.value === 'auto' ? undefined : event.target.value === 'true' })}>
            <option value="auto">Automatic</option>
            <option value="true">Always include reasoning_content</option>
            <option value="false">Only include it when present</option>
          </select>
        </label>
      </div> : null}
      <div className="border-t pt-2">
        <h4 className="mb-1 font-medium">Streaming and tool calls</h4>
        {(Object.keys(compatibilityFlags) as (keyof typeof compatibilityFlags)[]).map(key => flag(key, compatibilityFlags[key]))}
      </div>
      <div className="space-y-2 border-t pt-2">
        <h4 className="font-medium">Sampling</h4>
        <p className="text-muted-foreground">Leave a field empty to let the server choose.</p>
        <div className={grid}>
          {(Object.keys(samplingFields) as (keyof typeof samplingFields)[]).map(key => {
            const { label, min, max } = samplingFields[key];
            return <label key={key} className="space-y-1">{label}
              <Input type="number" min={min} max={max} step={key === 'top_k' ? 1 : 'any'} placeholder="Server default"
                value={value.samplingParams?.[key] ?? ''} onChange={event => update({
                  samplingParams: { ...value.samplingParams, [key]: event.target.value === '' ? undefined : event.target.valueAsNumber },
                })} />
            </label>;
          })}
        </div>
      </div>
      <div className="space-y-2 border-t pt-2">
        <h4 className="font-medium">Token prices</h4>
        <p className="text-muted-foreground">USD per million tokens, for cost estimates only. Leave blank for a free local model.</p>
        <div className={grid}>
          {(Object.keys(priceFields) as (keyof typeof priceFields)[]).map(key => <label key={key} className="space-y-1">{priceFields[key]}
            <Input type="number" min={0} step="any" placeholder="0" value={value.cost?.[key] ?? ''} onChange={event => update({
              cost: { ...value.cost, [key]: event.target.value === '' ? undefined : event.target.valueAsNumber },
            })} />
          </label>)}
        </div>
      </div>
      <Button type="button" variant="secondary" onClick={() => onChange({})}>Reset advanced settings</Button>
    </fieldset> : null}
  </div>;
}
