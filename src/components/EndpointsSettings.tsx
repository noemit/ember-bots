import * as React from 'react';
import { ArrowUpCircle, Check, Copy, Play, RotateCw, Square, Trash2 } from 'lucide-react';
import InstanceAlignment from './InstanceAlignment';
import EndpointForm from './EndpointForm';
import SshEndpointSetup from './SshEndpointSetup';
import ContainerEndpointSetup from './ContainerEndpointSetup';
import { Button } from '@/components/ui/button';
import { copyText } from '@/lib/clipboard';
import { endpointError, endpointTestCopy, removeEndpoint, upsertEndpoint, type EndpointDraft } from '@/lib/endpoints';
import { kilnUpdateState } from '@/lib/kilnUpdateNotice';
import type { ModelRefreshOptions } from '@/lib/providerSharing';
import type {
  ContainerActionKind,
  ContainerRuntimeKind,
  EmberSettingsPatch,
  Instance,
  PiEndpoint,
  RemoveContainerMode,
} from '../types';

export type EndpointsSettingsProps = {
  endpoints: PiEndpoint[];
  instances: Instance[];
  onChange: (patch: EmberSettingsPatch) => void | Promise<unknown>;
  onRefreshInstances?: () => void;
  onRefreshModels?: (endpointId: string, options?: ModelRefreshOptions) => Promise<unknown> | void;
  initialRemovingId?: string | null;
  onboarding?: boolean;
  localHarnessEnabled?: boolean;
  dismissedInstances?: readonly string[];
  dismissedSshHosts?: readonly string[];
};
const empty: EndpointDraft = { label: '', url: '', token: '' };

export const BUILTIN_LOCAL_ENDPOINT_ID = 'pi:local';

export const canRemoveEndpoint = (endpoint: Pick<PiEndpoint, 'id'>): boolean =>
  endpoint.id !== BUILTIN_LOCAL_ENDPOINT_ID;

export const initialEndpointLocation = (endpoints: readonly Pick<PiEndpoint, 'id'>[]): 'local' | 'remote' =>
  endpoints.some((endpoint) => endpoint.id === BUILTIN_LOCAL_ENDPOINT_ID) ? 'remote' : 'local';

export type CommitEndpointsResult = {
  ok: boolean;
  error?: string;
};

const sanitizeFailureDetail = (error: unknown): string | undefined => {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const trimmed = raw.trim();
  if (!trimmed || /\b(HTTP\s*\d+|undefined|null|stack)\b/i.test(trimmed)) return undefined;
  return trimmed.replace(/!+$/, '');
};

export const formatEndpointSaveError = (
  label: string,
  action: 'save' | 'remove',
  error?: unknown,
): string => {
  const detail = sanitizeFailureDetail(error);
  const name = label.trim() || 'this connection';
  if (action === 'remove') {
    return `Ember couldn't remove ${name}${detail ? ` (${detail})` : ''}. Your settings file may be read-only or unavailable right now — check that it is writable and choose Confirm remove again.`;
  }
  return `Ember couldn't save ${name}${detail ? ` (${detail})` : ''}. Your settings file may be read-only or unavailable right now — check that it is writable and try again.`;
};

export const commitEndpoints = (
  next: PiEndpoint[],
  onChange: (patch: EmberSettingsPatch) => void | Promise<unknown>,
  onRefreshInstances?: () => void,
): Promise<CommitEndpointsResult> =>
  Promise.resolve(onChange({ piEndpoints: next })).then(
    () => {
      onRefreshInstances?.();
      return { ok: true };
    },
    (error: unknown) => ({
      ok: false,
      error: sanitizeFailureDetail(error),
    }),
  );

export const confirmRemoveEndpoint = (
  endpoints: PiEndpoint[],
  removingId: string,
  onChange: (patch: EmberSettingsPatch) => void | Promise<unknown>,
  onRefreshInstances?: () => void,
): { nextRemoving: null; promise: Promise<CommitEndpointsResult> | null } => {
  const target = endpoints.find((endpoint) => endpoint.id === removingId);
  if (!target || !canRemoveEndpoint(target)) return { nextRemoving: null, promise: null };
  return {
    nextRemoving: null,
    promise: commitEndpoints(removeEndpoint(endpoints, removingId), onChange, onRefreshInstances),
  };
};

export default function EndpointsSettings({
  endpoints,
  instances,
  onChange,
  onRefreshInstances,
  onRefreshModels,
  initialRemovingId = null,
  onboarding = false,
  localHarnessEnabled = true,
  dismissedInstances = [],
  dismissedSshHosts = [],
}: EndpointsSettingsProps) {
  const [location, setLocation] = React.useState<'local' | 'remote' | 'ssh' | 'container'>(() => initialEndpointLocation(endpoints));
  const [draft, setDraft] = React.useState<EndpointDraft>(empty);
  const [editing, setEditing] = React.useState<string | null>(null);
  const [removing, setRemoving] = React.useState<string | null>(initialRemovingId);
  const [removingInFlight, setRemovingInFlight] = React.useState<{ id: string; mode?: RemoveContainerMode } | null>(null);
  const [updatingSshId, setUpdatingSshId] = React.useState<string | null>(null);
  const [containerActionId, setContainerActionId] = React.useState<string | null>(null);
  const [copiedUninstallId, setCopiedUninstallId] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState('');
  const [removeError, setRemoveError] = React.useState('');
  const [testing, setTesting] = React.useState<string | null>(null);
  const [results, setResults] = React.useState<Record<string, string>>({});
  const revision = React.useRef(0);
  const mounted = React.useRef(true);
  const endpointsRef = React.useRef(endpoints);
  endpointsRef.current = endpoints;
  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const desktop =
    typeof window !== 'undefined' &&
    window.ember?.capabilities?.endpointManagement !== false &&
    typeof window.ember?.testPiEndpoint === 'function';
  const commit = (next: PiEndpoint[]) => commitEndpoints(next, onChange, onRefreshInstances);
  const changeDraft = (next: EndpointDraft) => {
    revision.current += 1; setDraft(next); setError(''); setResults(prev => ({ ...prev, draft: '' }));
  };
  const mutating = saving || removingInFlight !== null || containerActionId !== null || updatingSshId !== null;
  const selectLocation = (next: 'local' | 'remote' | 'ssh' | 'container') => {
    if (next !== 'remote' && editing !== null) {
      changeDraft(empty);
      setEditing(null);
    }
    setLocation(next);
  };
  const save = async () => {
    if (mutating) return;
    const latest = endpointsRef.current;
    const failure = endpointError(draft, latest);
    if (failure) { setError(failure); return; }
    setSaving(true);
    setError('');
    const result = await commit(upsertEndpoint(endpointsRef.current, draft));
    if (!mounted.current) return;
    setSaving(false);
    if (!result.ok) {
      setError(formatEndpointSaveError(draft.label || 'this connection', 'save', result.error));
      return;
    }
    changeDraft(empty);
    setEditing(null);
    setRemoving(null);
    setRemoveError('');
  };
  const performRemove = async (endpoint: PiEndpoint) => {
    if (mutating) return;
    setRemovingInFlight({ id: endpoint.id });
    setRemoveError('');
    const { promise } = confirmRemoveEndpoint(endpointsRef.current, endpoint.id, onChange, onRefreshInstances);
    const result: CommitEndpointsResult = promise
      ? await promise
      : { ok: false, error: 'built-in connections stay managed by Ember' };
    if (!mounted.current) return;
    setRemovingInFlight(null);
    if (!result.ok) {
      setRemoveError(formatEndpointSaveError(endpoint.label, 'remove', result.error));
      return;
    }
    setRemoving(null);
    setRemoveError('');
    setError('');
    setResults((prev) => {
      if (!(endpoint.id in prev)) return prev;
      const next = { ...prev };
      delete next[endpoint.id];
      return next;
    });
    if (editing === endpoint.id) {
      changeDraft(empty);
      setEditing(null);
    }
  };
  const test = async (value: EndpointDraft, key: string) => {
    const failure = endpointError(value);
    if (failure) { setResults(prev => ({ ...prev, [key]: failure })); return; }
    const version = revision.current;
    setTesting(key);
    try {
      const result = await window.ember.testPiEndpoint!(value);
      if (key !== 'draft' || revision.current === version) setResults(prev => ({ ...prev, [key]: endpointTestCopy(value.label, result.outcome, result.authLayer) }));
    } catch {
      if (key !== 'draft' || revision.current === version) setResults(prev => ({ ...prev, [key]: endpointTestCopy(value.label, 'unreachable') }));
    } finally { setTesting(null); }
  };
  const canSsh = desktop && typeof window.ember?.setupSshKiln === 'function';
  const canContainer =
    desktop &&
    window.ember?.capabilities?.containerManagement === true &&
    typeof window.ember?.createContainerKiln === 'function';
  const containerRuntimeLabel = (runtime: ContainerRuntimeKind): string => {
    if (runtime === 'apple-container') return 'Apple container';
    if (runtime === 'wsl-podman') return 'Podman (WSL2)';
    if (runtime === 'podman') return 'Podman';
    return 'Docker';
  };
  const handleContainerCreated = (endpoint: PiEndpoint, message: string) => {
    onRefreshInstances?.();
    if (mounted.current) {
      setResults((prev) => ({ ...prev, [endpoint.id]: message }));
    }
  };
  const runContainerAction = async (endpoint: PiEndpoint, action: ContainerActionKind) => {
    if (!window.ember?.containerKilnAction || mutating) return;
    setContainerActionId(`${endpoint.id}:${action}`);
    try {
      const res = await window.ember.containerKilnAction(endpoint.id, action);
      if (!mounted.current) return;
      setResults((prev) => ({ ...prev, [endpoint.id]: res.message }));
      if (res.ok) {
        onRefreshInstances?.();
      }
    } catch {
      if (mounted.current) {
        setResults((prev) => ({
          ...prev,
          [endpoint.id]: `Ember couldn’t ${action} ${endpoint.label}. Check your container runtime and try again.`,
        }));
      }
    } finally {
      if (mounted.current) setContainerActionId(null);
    }
  };
  const performContainerRemove = async (endpoint: PiEndpoint, mode: RemoveContainerMode) => {
    if (!window.ember?.removeContainerKiln || mutating) return;
    setRemovingInFlight({ id: endpoint.id, mode });
    setRemoveError('');
    try {
      const res = await window.ember.removeContainerKiln(endpoint.id, mode);
      if (!mounted.current) return;
      if (!res.ok) {
        setRemoveError(res.message);
        return;
      }
      setRemoving(null);
      setRemoveError('');
      setError('');
      setResults((prev) => {
        if (!(endpoint.id in prev)) return prev;
        const next = { ...prev };
        delete next[endpoint.id];
        return next;
      });
      if (editing === endpoint.id) {
        changeDraft(empty);
        setEditing(null);
      }
      onRefreshInstances?.();
    } catch {
      if (mounted.current) {
        setRemoveError(`Ember couldn’t remove ${endpoint.label}. Try again or remove it from your container runtime.`);
      }
    } finally {
      if (mounted.current) setRemovingInFlight(null);
    }
  };
  const handleSshConnected = async (endpoint: PiEndpoint, message: string) => {
    const next = upsertEndpoint(endpointsRef.current, endpoint);
    await commit(next);
    if (mounted.current) {
      setResults((prev) => ({ ...prev, [endpoint.id]: message }));
    }
  };
  const updateSshEndpoint = async (endpoint: PiEndpoint) => {
    if (!endpoint.ssh || !window.ember?.setupSshKiln || mutating) return;
    setUpdatingSshId(endpoint.id);
    try {
      const result = await window.ember.setupSshKiln({
        target: endpoint.ssh.target,
        label: endpoint.label,
        lifetime: endpoint.ssh.lifetime,
        remotePort: endpoint.ssh.remotePort,
        mode: 'update',
        remoteHome: endpoint.ssh.remoteHome,
        binaryPath: endpoint.ssh.binaryPath,
        existingEndpointId: endpoint.id,
      });
      if (!mounted.current) return;
      if (result.ok) {
        await handleSshConnected(result.endpoint, result.message);
      } else {
        setResults((prev) => ({ ...prev, [endpoint.id]: result.message }));
      }
    } catch {
      if (mounted.current) {
        setResults((prev) => ({
          ...prev,
          [endpoint.id]: `Ember couldn’t update Kiln on ${endpoint.label} over SSH. Check the SSH connection and try again.`,
        }));
      }
    } finally {
      if (mounted.current) setUpdatingSshId(null);
    }
  };
  const sshUninstallCommandFor = (endpoint: PiEndpoint): string => {
    const bin = endpoint.ssh?.binaryPath || '$HOME/.local/bin/tinder';
    return `systemctl --user disable --now ember-kiln.service 2>/dev/null; rm -f "$HOME/.config/systemd/user/ember-kiln.service" "${bin}"`;
  };
  return <div className="flex flex-col gap-4">
    <section aria-label="Add connection" className="flex flex-col gap-3">
      <h3 className="text-sm font-medium">Add computer or container</h3>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Where is Kiln running?">
        <Button size="sm" variant={location === 'local' ? 'secondary' : 'outline'} aria-pressed={location === 'local'} onClick={() => selectLocation('local')}>On this computer</Button>
        <Button size="sm" variant={location === 'remote' ? 'secondary' : 'outline'} aria-pressed={location === 'remote'} onClick={() => selectLocation('remote')}>On another computer or container</Button>
        {canSsh ? (
          <Button size="sm" variant={location === 'ssh' ? 'secondary' : 'outline'} aria-pressed={location === 'ssh'} onClick={() => selectLocation('ssh')}>Over SSH</Button>
        ) : null}
        {canContainer ? (
          <Button size="sm" variant={location === 'container' ? 'secondary' : 'outline'} aria-pressed={location === 'container'} onClick={() => selectLocation('container')}>Create a container</Button>
        ) : null}
      </div>
      {location === 'local' ? <>
        <p className="text-xs text-muted-foreground">Ember includes a local Kiln. No network setup is needed. It starts with Ember and stops when you quit Ember, not when you close its window on macOS.</p>
        <details className="text-xs"><summary className="cursor-pointer py-2">Connect a separate local Kiln</summary><p className="mb-2 text-muted-foreground">A Tinder-managed Kiln has its own lifetime. Use its local URL and bearer token; quitting Ember leaves it running.</p><Button size="sm" variant="outline" onClick={() => { setEditing(null); changeDraft({ ...empty, url: 'http://127.0.0.1:3003' }); selectLocation('remote'); }}>Enter local connection details</Button></details>
      </> : location === 'container' && canContainer ? (
        <ContainerEndpointSetup existingLabels={endpoints.map((ep) => ep.label)} onCreated={handleContainerCreated} />
      ) : location === 'ssh' && canSsh ? (
        <SshEndpointSetup
          onConnected={handleSshConnected}
          dismissedHosts={dismissedSshHosts}
          onDismissHost={(alias) => {
            if (!dismissedSshHosts.includes(alias)) {
              void onChange({ dismissedSshHosts: [...dismissedSshHosts, alias] });
            }
          }}
          onRestoreDismissedHosts={() => void onChange({ dismissedSshHosts: [] })}
        />
      ) : <>
        <p className="text-xs text-muted-foreground">Enter the Kiln URL and bearer token. In the other Ember, open Settings → Remote access → Share this Kiln. For Tinder, ask its owner for connection details. Connecting never changes that host’s network.</p>
        {!desktop ? <p className="text-xs">Open Ember on the desktop to add, edit or test connections. This browser cannot read or change their credentials.</p> : <>
          {editing && <p className="text-xs font-medium">Editing connection</p>}
          <EndpointForm draft={draft} onChange={changeDraft} />
          <div className="flex gap-2"><Button size="sm" variant="outline" disabled={testing !== null || mutating} onClick={() => void test(draft, 'draft')}>{testing === 'draft' ? 'Testing connection…' : 'Test connection'}</Button><Button size="sm" disabled={mutating} onClick={() => void save()}>{saving ? (editing ? 'Saving connection…' : 'Adding connection…') : (editing ? 'Save connection' : 'Add connection')}</Button>{editing && <Button size="sm" variant="ghost" disabled={mutating} onClick={() => { changeDraft(empty); setEditing(null); }}>Cancel edit</Button>}</div>
          {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
          {results.draft && <p role="status" className="text-xs">{results.draft}</p>}
        </>}
      </>}
    </section>
    {endpoints.length > 0 && <section aria-label="Machines/Containers" className="flex flex-col gap-2 border-t pt-3">
      <h3 className="text-xs font-medium">Machines/Containers</h3>
      {endpoints.map(endpoint => {
        const instance = instances.find(i => i.id === endpoint.id);
        const updateOlder = Boolean(endpoint.ssh && canSsh && instance && kilnUpdateState(instance) === 'older');
        const containerUpdateOlder = Boolean(endpoint.container && canContainer && instance && kilnUpdateState(instance) === 'older');
        const restarting = containerActionId === `${endpoint.id}:restart`;
        const showStop = instance?.status === 'ready' || instance?.status === 'unsupported' || containerActionId === `${endpoint.id}:stop`;
        return <div data-endpoint={endpoint.id} key={endpoint.id} className="rounded-lg border p-3 text-xs">
        <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{endpoint.label}</span><span className="text-muted-foreground">{({ ready: 'Connected', checking: 'Checking connection', unreachable: 'Not answering', unsupported: 'Needs a compatible Kiln' })[instance?.status ?? 'checking']}</span>
          {desktop && <>
            <Button size="xs" variant="ghost" disabled={testing !== null || mutating} onClick={() => void test(endpoint, endpoint.id)}>{testing === endpoint.id ? 'Testing…' : 'Test'}</Button>
            {endpoint.container && canContainer ? (
              <>
                {instance?.status === 'unreachable' ? (
                  <Button size="xs" variant="outline" aria-label={`Start ${endpoint.label}`} disabled={mutating} onClick={() => void runContainerAction(endpoint, 'start')}>
                    <Play className="size-3" aria-hidden="true" />
                    {containerActionId === `${endpoint.id}:start` ? 'Starting…' : 'Start'}
                  </Button>
                ) : showStop ? (
                  <Button size="xs" variant="ghost" aria-label={`Stop ${endpoint.label}`} disabled={mutating} onClick={() => void runContainerAction(endpoint, 'stop')}>
                    <Square className="size-3" aria-hidden="true" />
                    {containerActionId === `${endpoint.id}:stop` ? 'Stopping…' : 'Stop'}
                  </Button>
                ) : null}
                <Button size="xs" variant="ghost" aria-label={`Restart ${endpoint.label}`} disabled={mutating} onClick={() => void runContainerAction(endpoint, 'restart')}>
                  <RotateCw className={restarting ? 'size-3 animate-spin' : 'size-3'} aria-hidden="true" />
                  {restarting ? 'Restarting…' : 'Restart'}
                </Button>
                {containerUpdateOlder ? (
                  <Button size="xs" variant="outline" aria-label={`Update Kiln in ${endpoint.label}`} disabled={mutating} onClick={() => void runContainerAction(endpoint, 'update')}>
                    <ArrowUpCircle className="size-3" aria-hidden="true" />
                    {containerActionId === `${endpoint.id}:update` ? 'Updating container…' : 'Update Kiln'}
                  </Button>
                ) : null}
              </>
            ) : null}
            {updateOlder ? (
              <Button size="xs" variant="outline" disabled={mutating} onClick={() => void updateSshEndpoint(endpoint)}>
                <ArrowUpCircle className="size-3" aria-hidden="true" />
                {updatingSshId === endpoint.id ? 'Updating via SSH…' : 'Update via SSH'}
              </Button>
            ) : null}
            <Button size="xs" variant="ghost" disabled={mutating} onClick={() => { setRemoving(null); setRemoveError(''); changeDraft(endpoint); setEditing(endpoint.id); setLocation('remote'); }}>Edit {endpoint.label}</Button>
            {canRemoveEndpoint(endpoint) && (
              <Button
                size="xs"
                variant="ghost"
                disabled={mutating}
                onClick={() => {
                  setRemoving(endpoint.id);
                  setRemoveError('');
                  if (editing === endpoint.id) {
                    changeDraft(empty);
                    setEditing(null);
                  }
                }}
              >
                <Trash2 />Remove {endpoint.label}
              </Button>
            )}
          </>}
        </div>
        <p className="mt-1 break-all text-muted-foreground">
          {endpoint.container
            ? `${containerRuntimeLabel(endpoint.container.runtime)} (${endpoint.container.containerName} · ${endpoint.container.preset === 'minimal' ? 'Minimal' : 'Developer'} · ${endpoint.container.workspaceHostPath ? `${endpoint.container.workspaceHostPath}${endpoint.container.workspaceReadOnly ? ' (read-only)' : ''}` : 'Isolated workspace'}) · ${endpoint.url}`
            : endpoint.ssh
              ? `via SSH (${endpoint.ssh.target} · ${endpoint.ssh.lifetime === 'ephemeral' ? 'This session only' : 'Background service'}) · ${endpoint.url}`
              : endpoint.url}
        </p>
        {results[endpoint.id] && <p className="mt-2" role="status">{results[endpoint.id]}</p>}
        {desktop && canRemoveEndpoint(endpoint) && removing === endpoint.id ? (
          <div className="mt-2 space-y-2 border-t pt-2" role="group" aria-label={`Remove ${endpoint.label}`}>
            <p className="text-muted-foreground">
              {endpoint.container && canContainer ? (
                <>
                  Choose how to remove {endpoint.label} from Ember. Disconnect only leaves the container running. Remove container (keep data) stops and removes the container while keeping its data volume. Remove container &amp; delete data stops the container and permanently deletes its conversations and volumes.
                </>
              ) : (
                <>
                  Remove {endpoint.label} and its saved credentials from this Ember?{' '}
                  {endpoint.ssh?.lifetime === 'ephemeral'
                    ? `Its session-only SSH tunnel will close; conversations remain on ${endpoint.ssh.target}.`
                    : `${endpoint.label} keeps running, and its conversations stay on that host.`}
                </>
              )}
            </p>
            {endpoint.ssh?.lifetime === 'service' ? (
              <div className="space-y-1 rounded bg-muted/40 p-2">
                <p className="text-muted-foreground">
                  To uninstall Tinder from {endpoint.ssh.target} yourself later, run:
                </p>
                <div className="flex items-center gap-2 font-mono text-[11px]">
                  <code className="min-w-0 flex-1 break-all">{sshUninstallCommandFor(endpoint)}</code>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      void copyText(sshUninstallCommandFor(endpoint)).then((ok) => {
                        if (ok && mounted.current) setCopiedUninstallId(endpoint.id);
                      });
                    }}
                  >
                    {copiedUninstallId === endpoint.id ? <Check className="size-3" /> : <Copy className="size-3" />}
                    {copiedUninstallId === endpoint.id ? 'Copied' : 'Copy'}
                  </Button>
                </div>
              </div>
            ) : null}
            {removeError ? <p role="alert" className="text-destructive">{removeError}</p> : null}
            <div className="flex flex-wrap items-center gap-2">
              {endpoint.container && canContainer ? (
                <>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={mutating}
                    onClick={() => void performContainerRemove(endpoint, 'disconnect-only')}
                  >
                    {removingInFlight?.id === endpoint.id && removingInFlight.mode === 'disconnect-only'
                      ? 'Disconnecting…'
                      : 'Disconnect only'}
                  </Button>
                  <Button
                    size="xs"
                    variant="secondary"
                    disabled={mutating}
                    onClick={() => void performContainerRemove(endpoint, 'remove-container')}
                  >
                    {removingInFlight?.id === endpoint.id && removingInFlight.mode === 'remove-container'
                      ? 'Removing…'
                      : 'Remove container (keep data)'}
                  </Button>
                  <Button
                    size="xs"
                    variant="destructive"
                    disabled={mutating}
                    onClick={() => void performContainerRemove(endpoint, 'delete-all')}
                  >
                    {removingInFlight?.id === endpoint.id && removingInFlight.mode === 'delete-all'
                      ? 'Deleting…'
                      : 'Remove container & delete data'}
                  </Button>
                </>
              ) : (
                <Button
                  size="xs"
                  variant="destructive"
                  disabled={mutating}
                  onClick={() => void performRemove(endpoint)}
                >
                  {removingInFlight?.id === endpoint.id ? 'Removing…' : 'Confirm remove'}
                </Button>
              )}
              <Button
                size="xs"
                variant="ghost"
                disabled={mutating}
                onClick={() => { setRemoving(null); setRemoveError(''); }}
              >
                Cancel
              </Button>
            </div>
          </div>
        ) : null}
      </div>;
      })}
    </section>}
    {!onboarding && desktop ? (
      <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-xs">
        <div>
          <p className="font-medium">Run Ember on this computer</p>
          <p className="text-muted-foreground">Turn off if you only connect to remote machines.</p>
        </div>
        <Button
          size="sm"
          variant={localHarnessEnabled ? 'secondary' : 'outline'}
          onClick={() => void onChange({ localHarnessEnabled: !localHarnessEnabled })}
        >
          {localHarnessEnabled ? 'Enabled' : 'Turn back on'}
        </Button>
      </div>
    ) : null}
    {!onboarding && dismissedInstances.length > 0 ? (
      <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-xs">
        <p className="text-muted-foreground">
          {dismissedInstances.length} forgotten OpenChamber {dismissedInstances.length === 1 ? 'host is' : 'hosts are'} hidden from the list.
        </p>
        <Button size="sm" variant="outline" onClick={() => void onChange({ dismissedInstances: [] })}>
          Restore forgotten hosts
        </Button>
      </div>
    ) : null}
    {!onboarding ? (
      <InstanceAlignment instances={instances} endpoints={endpoints} onSave={commit} onProviderChange={onRefreshModels} />
    ) : null}
  </div>;
}
