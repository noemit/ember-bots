import * as React from 'react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import SecretInput from './ui/secret-input';
import { Textarea } from './ui/textarea';
import { piCustomProviders, type PiCustomProvider } from '../piApi';

const sanitizeDetail = (failure: unknown): string | undefined => {
  const raw = failure instanceof Error ? failure.message : typeof failure === 'string' ? failure : '';
  const trimmed = raw.trim();
  if (!trimmed || /\b(HTTP\s*\d+|undefined|null|stack)\b/i.test(trimmed)) return undefined;
  return trimmed.replace(/!+$/, '');
};

export const formatCustomProviderError = (hostName: string, action: string, failure: unknown): string => {
  const host = hostName.trim() || 'This Kiln';
  const detail = sanitizeDetail(failure);
  if (detail) {
    return `${host} could not ${action} (${detail}). Check that ${host} is answering and try again.`;
  }
  return `${host} did not answer while trying to ${action}. Check its connection and try again.`;
};

/** Shared by Settings and onboarding. Remounted per Kiln so secrets never follow host switches. */
export default function CustomProviders({ endpointId, hostName, onChange }: {
  endpointId: string; hostName: string; onChange: (name?: string) => Promise<void>;
}) {
  const [providers, setProviders] = React.useState<PiCustomProvider[]>([]);
  const [editing, setEditing] = React.useState<PiCustomProvider | 'new' | null>(null);
  const [name, setName] = React.useState('');
  const [baseUrl, setBaseUrl] = React.useState('');
  const [ids, setIds] = React.useState('');
  const modelsId = React.useId();
  const [apiKey, setApiKey] = React.useState('');
  const [replaceKey, setReplaceKey] = React.useState(false);
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [removing, setRemoving] = React.useState<string | null>(null);
  const generation = React.useRef(0);
  const inFlight = React.useRef(false);
  React.useEffect(() => {
    let active = true;
    const counter = generation;
    inFlight.current = false;
    void piCustomProviders<{ providers: PiCustomProvider[] }>(endpointId).then(result => { if (active) setProviders(result.providers); }).catch(() => {
      // Older hosts still show their normal providers. The editor explains compatibility on use.
    });
    return () => { active = false; counter.current++; inFlight.current = false; };
  }, [endpointId]);
  const start = (provider: PiCustomProvider | 'new') => {
    if (inFlight.current) return;
    generation.current++;
    setEditing(provider); setError(''); setApiKey(''); setReplaceKey(false); setRemoving(null);
    setName(provider === 'new' ? '' : provider.name);
    setBaseUrl(provider === 'new' ? '' : provider.baseUrl);
    setIds(provider === 'new' ? '' : provider.modelIds.join('\n'));
  };
  const savedKey = editing && editing !== 'new' && editing.hasApiKey;
  const secret = savedKey && !replaceKey ? undefined : apiKey;
  const run = async (action: string, operation: (version: number, targetEndpoint: string) => Promise<void>) => {
    if (inFlight.current) return;
    const version = generation.current;
    const targetEndpoint = endpointId;
    inFlight.current = true;
    setBusy(true); setError('');
    try { await operation(version, targetEndpoint); } catch (failure) {
      if (version === generation.current) setError(formatCustomProviderError(hostName, action, failure));
    } finally {
      if (version === generation.current) {
        inFlight.current = false;
        setBusy(false);
      }
    }
  };
  const refresh = async (targetEndpoint = endpointId, version = generation.current) => {
    const result = await piCustomProviders<{ providers: PiCustomProvider[] }>(targetEndpoint);
    if (version === generation.current) setProviders(result.providers);
  };
  return <section className="flex flex-col gap-2" aria-label="Custom OpenAI-compatible providers">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-medium">Custom / OpenAI-compatible</h3>
      {!editing ? <Button variant="secondary" disabled={busy} onClick={() => start('new')}>Add custom provider</Button> : null}
    </div>
    <p className="text-xs text-muted-foreground">Connect a self-hosted server, including a LAN host such as NVIDIA Spark. {hostName} makes the requests and stores any API key; Ember does not save it.</p>
    {providers.map(provider => <div key={provider.id} className="flex flex-wrap items-center gap-2 border-b py-2 text-xs">
      <div className="min-w-0 flex-1 basis-44 break-all"><p className="font-medium">{provider.name}</p><p className="text-muted-foreground">{provider.baseUrl} · {provider.hasApiKey ? 'API key saved' : 'No key needed'}</p></div>
      <Button variant="ghost" aria-label={`Edit ${provider.name}`} disabled={busy} onClick={() => start(provider)}>Edit</Button>
      <Button variant="ghost" aria-label={`Remove ${provider.name}`} disabled={busy} onClick={() => { setRemoving(provider.id); setEditing(null); setApiKey(''); setError(''); }}>Remove</Button>
      {provider.problem ? <p role="status" className="w-full text-destructive">{provider.problem}</p> : null}
      {removing === provider.id ? <div className="flex w-full flex-wrap gap-2" role="group" aria-label={`Remove ${provider.name}`}>
        <p className="w-full">Remove this provider and its key from {hostName}? Existing model choices stay unchanged and may need a replacement.</p>
        <Button variant="destructive" disabled={busy} onClick={() => void run(`remove ${provider.name}`, async (version, targetEndpoint) => {
          await piCustomProviders(targetEndpoint, `/${provider.id}`, 'DELETE');
          if (version !== generation.current) return;
          setRemoving(null);
          setProviders(prev => prev.filter(entry => entry.id !== provider.id));
          await refresh(targetEndpoint, version);
          if (version === generation.current) await onChange();
        })}>{busy && removing === provider.id ? 'Removing…' : 'Confirm remove'}</Button>
        <Button variant="ghost" disabled={busy} onClick={() => { setRemoving(null); setError(''); }}>Cancel</Button>
      </div> : null}
    </div>)}
    {editing ? <form className="flex flex-col gap-3 rounded-lg bg-card p-3 sm:p-4" aria-label="Custom provider editor" onSubmit={event => {
      event.preventDefault(); void run(editing === 'new' ? 'add this custom provider' : `save ${editing.name}`, async (version, targetEndpoint) => {
        await piCustomProviders(targetEndpoint, editing === 'new' ? '' : `/${editing.id}`, editing === 'new' ? 'POST' : 'PUT', {
          name, baseUrl, modelIds: ids.split('\n').map(id => id.trim()).filter(Boolean), ...(secret === undefined ? {} : { apiKey: secret }),
        });
        if (version !== generation.current) return;
        const savedName = name;
        setApiKey(''); setEditing(null);
        await refresh(targetEndpoint, version);
        if (version === generation.current) await onChange(savedName);
      });
    }}>
      <label className="flex flex-col gap-1.5 text-sm">Display name<Input autoFocus required maxLength={100} value={name} disabled={busy} onChange={event => setName(event.target.value)} placeholder="Spark · DeepSeek" /></label>
      <label className="flex flex-col gap-1.5 text-sm">Base URL<Input required type="url" value={baseUrl} disabled={busy} onChange={event => setBaseUrl(event.target.value)} placeholder="http://spark:8000/v1" /></label>
      <p className="text-xs text-muted-foreground">Include the API path (usually /v1). Use plain HTTP only on a trusted private network.</p>
      {savedKey ? <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={replaceKey} disabled={busy} onChange={event => { setReplaceKey(event.target.checked); setApiKey(''); }} />Replace or remove saved API key</label> : null}
      {!savedKey || replaceKey ? <label className="flex flex-col gap-1.5 text-sm">API key (optional)<SecretInput value={apiKey} disabled={busy} onChange={event => setApiKey(event.target.value)} placeholder="Leave empty for a keyless server" /></label> : <p className="text-xs text-muted-foreground">The saved key stays on {hostName}. If you change the base URL, re-enter the key or choose keyless access.</p>}
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor={modelsId} className="text-sm">Model IDs (one per line)</label>
          <Button type="button" variant="secondary" disabled={busy || !baseUrl.trim()} onClick={() => void run('discover models', async (version, targetEndpoint) => {
            const result = await piCustomProviders<{ modelIds: string[]; error?: string }>(targetEndpoint, '/discover', 'POST', {
              baseUrl, ...(editing === 'new' ? {} : { id: editing.id }), ...(secret === undefined ? {} : { apiKey: secret }),
            });
            if (version !== generation.current) return;
            if (result.error) setError(result.error);
            else setIds(current => [...new Set([...current.split('\n').filter(Boolean), ...result.modelIds])].join('\n'));
          })}>{busy ? 'Waiting for Kiln…' : 'Discover models'}</Button>
        </div>
        <Textarea id={modelsId} className="min-h-20 resize-y" required value={ids} disabled={busy} onChange={event => setIds(event.target.value)} placeholder="deepseek-v4.1-flash" />
      </div>
      <p className="text-xs text-muted-foreground">Enter the exact model IDs your server accepts, or use Discover models to fetch them. Models use standard OpenAI chat completions; context defaults to 8k and text input.</p>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy || !name.trim() || !baseUrl.trim() || !ids.trim()}>Save custom provider</Button>
        <Button type="button" variant="ghost" disabled={busy} onClick={() => { generation.current++; setEditing(null); setApiKey(''); setError(''); }}>Cancel</Button>
      </div>
    </form> : null}
    {error ? <p role="status" className="text-xs text-destructive">{error}</p> : null}
  </section>;
}
