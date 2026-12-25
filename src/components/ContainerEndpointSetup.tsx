import * as React from 'react';
import {
  Box,
  Check,
  Copy,
  FolderOpen,
  KeyRound,
  Loader2,
  Play,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { copyText } from '@/lib/clipboard';
import { cn } from '@/lib/utils';
import type {
  ContainerLifetime,
  ContainerPreset,
  ContainerProbeResult,
  ContainerRuntimeKind,
  PiEndpoint,
} from '../types';

type Props = {
  onCreated: (endpoint: PiEndpoint, message: string) => Promise<void> | void;
  initialProbe?: ContainerProbeResult | null;
  existingLabels?: readonly string[];
};

const CPU_OPTIONS = [1, 2, 4, 8] as const;
const MEMORY_OPTIONS_MB = [1024, 2048, 4096, 8192] as const;

const nextSandboxLabel = (existingLabels: readonly string[]): string => {
  const taken = new Set(existingLabels.map((item) => item.trim().toLowerCase()));
  if (!taken.has('sandbox')) return 'Sandbox';
  for (let index = 2; index < 100; index += 1) {
    const candidate = `Sandbox ${index}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return 'Sandbox';
};

export default function ContainerEndpointSetup({
  onCreated,
  initialProbe = null,
  existingLabels = [],
}: Props) {
  const hasProbeApi =
    typeof window !== 'undefined' && typeof window.ember?.probeContainerRuntimes === 'function';
  const [probing, setProbing] = React.useState(initialProbe === null && hasProbeApi);
  const [probe, setProbe] = React.useState<ContainerProbeResult | null>(initialProbe);
  const [probeError, setProbeError] = React.useState('');
  const [startingRuntime, setStartingRuntime] = React.useState(false);
  const [copiedCmd, setCopiedCmd] = React.useState(false);

  const [label, setLabel] = React.useState(() => nextSandboxLabel(existingLabels));
  const [runtime, setRuntime] = React.useState<ContainerRuntimeKind | null>(
    initialProbe ? (initialProbe.readyRuntime ?? initialProbe.startableRuntime ?? initialProbe.recommendedRuntime) : null,
  );
  const [preset, setPreset] = React.useState<ContainerPreset>('developer');
  const [workspaceMode, setWorkspaceMode] = React.useState<'isolated' | 'folder'>('isolated');
  const [workspaceHostPath, setWorkspaceHostPath] = React.useState('');
  const [workspaceReadOnly, setWorkspaceReadOnly] = React.useState(false);
  const [lifetime, setLifetime] = React.useState<ContainerLifetime>('persistent');
  const [cpus, setCpus] = React.useState(2);
  const [memoryMb, setMemoryMb] = React.useState(2048);

  const [passProviders, setPassProviders] = React.useState(initialProbe ? initialProbe.availableCredentials.providers : false);
  const [passGitIdentity, setPassGitIdentity] = React.useState(initialProbe ? initialProbe.availableCredentials.gitIdentity : false);
  const [passGhToken, setPassGhToken] = React.useState(false);

  const [creating, setCreating] = React.useState(false);
  const [statusMessage, setStatusMessage] = React.useState('');
  const [errorMessage, setErrorMessage] = React.useState('');

  const mounted = React.useRef(true);
  const probeSeq = React.useRef(0);
  const initializedCredentials = React.useRef(initialProbe !== null);
  const touchedCredentials = React.useRef({ providers: false, gitIdentity: false, ghToken: false });
  const existingLabelsRef = React.useRef(existingLabels);
  existingLabelsRef.current = existingLabels;

  const runProbe = React.useCallback(async () => {
    if (!window.ember?.probeContainerRuntimes) {
      setProbing(false);
      return;
    }
    const seq = ++probeSeq.current;
    setProbing(true);
    setProbeError('');
    try {
      const result = await window.ember.probeContainerRuntimes();
      if (!mounted.current || probeSeq.current !== seq) return;
      setProbe(result);
      setRuntime((prev) => {
        if (prev && result.runtimes.some((r) => r.runtime === prev)) return prev;
        return result.readyRuntime ?? result.startableRuntime ?? result.recommendedRuntime;
      });
      if (!initializedCredentials.current) {
        initializedCredentials.current = true;
        if (!touchedCredentials.current.providers) setPassProviders(result.availableCredentials.providers);
        if (!touchedCredentials.current.gitIdentity) setPassGitIdentity(result.availableCredentials.gitIdentity);
        if (!touchedCredentials.current.ghToken) setPassGhToken(false);
      } else {
        if (!result.availableCredentials.providers) setPassProviders(false);
        if (!result.availableCredentials.gitIdentity) setPassGitIdentity(false);
        if (!result.availableCredentials.ghToken) setPassGhToken(false);
      }
    } catch {
      if (mounted.current && probeSeq.current === seq) {
        setProbeError('Ember couldn’t check local container runtimes right now. Choose Re-check runtimes to try again.');
      }
    } finally {
      if (mounted.current && probeSeq.current === seq) setProbing(false);
    }
  }, []);

  React.useEffect(() => {
    mounted.current = true;
    if (initialProbe === null) {
      void runProbe();
    }
    return () => {
      mounted.current = false;
    };
  }, [initialProbe, runProbe]);

  const selectedEntry = React.useMemo(() => {
    if (!probe) return null;
    return (
      probe.runtimes.find((r) => r.runtime === runtime) ??
      probe.runtimes.find((r) => r.running) ??
      probe.runtimes[0] ??
      null
    );
  }, [probe, runtime]);

  const busy = creating || startingRuntime;

  const handleStartRuntime = async () => {
    if (!selectedEntry || !window.ember?.startContainerRuntime || busy || probing) return;
    setStartingRuntime(true);
    setErrorMessage('');
    setStatusMessage('');
    try {
      const res = await window.ember.startContainerRuntime(selectedEntry.runtime);
      if (!mounted.current) return;
      if (!res.ok) {
        setErrorMessage(res.message);
      } else {
        setStatusMessage(res.message);
        await runProbe();
      }
    } catch {
      if (mounted.current) {
        setErrorMessage(`Ember couldn’t start ${selectedEntry.label}. Start it in your terminal and choose Re-check runtimes.`);
      }
    } finally {
      if (mounted.current) setStartingRuntime(false);
    }
  };

  const handlePickFolder = async () => {
    if (!window.ember?.pickContainerFolder || busy) return;
    try {
      const picked = await window.ember.pickContainerFolder();
      if (mounted.current && picked) {
        setWorkspaceHostPath(picked);
        setWorkspaceMode('folder');
        setErrorMessage('');
      }
    } catch {
      if (mounted.current) {
        setErrorMessage('Ember couldn’t open the folder picker. Enter the folder path manually or try again.');
      }
    }
  };

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!window.ember?.createContainerKiln || busy || probing || !selectedEntry?.running) return;
    const trimmed = label.trim();
    if (!trimmed) {
      setErrorMessage('Enter a name for this container first.');
      return;
    }
    if (workspaceMode === 'folder' && !workspaceHostPath.trim()) {
      setErrorMessage('Choose a host folder to mount, or switch back to an isolated workspace.');
      return;
    }

    setCreating(true);
    setErrorMessage('');
    setStatusMessage(
      `Building the ${preset} image and starting ${trimmed} with ${selectedEntry.label}… The first build downloads base packages and takes about a minute.`
    );
    try {
      const result = await window.ember.createContainerKiln({
        label: trimmed,
        runtime: selectedEntry.runtime,
        preset,
        ...(workspaceMode === 'folder'
          ? { workspaceHostPath: workspaceHostPath.trim(), workspaceReadOnly }
          : {}),
        cpus,
        memoryMb,
        lifetime,
        passthrough: {
          providers: passProviders && Boolean(probe?.availableCredentials.providers),
          gitIdentity: passGitIdentity && Boolean(probe?.availableCredentials.gitIdentity),
          ghToken: passGhToken && Boolean(probe?.availableCredentials.ghToken),
        },
      });
      if (!mounted.current) return;
      if (!result.ok) {
        setErrorMessage(result.message);
        setStatusMessage('');
        return;
      }
      setStatusMessage(result.message);
      setLabel(nextSandboxLabel([...existingLabelsRef.current, trimmed]));
      await onCreated(result.endpoint, result.message);
    } catch {
      if (mounted.current) {
        setErrorMessage('Ember couldn’t finish creating this container. Check your container runtime and try again.');
        setStatusMessage('');
      }
    } finally {
      if (mounted.current) setCreating(false);
    }
  };

  const installCmd = selectedEntry?.installCommand ?? probe?.runtimes[0]?.installCommand;
  const folderMissing = workspaceMode === 'folder' && !workspaceHostPath.trim();

  return (
    <div className="space-y-4 rounded-lg border bg-muted/15 p-4 text-xs">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5 font-medium text-foreground">
            <Box className="size-3.5 text-muted-foreground" aria-hidden="true" />
            <span>Create an isolated Kiln container</span>
          </div>
          <p className="text-muted-foreground">
            Runs a sandboxed Linux Kiln on this computer, bound only to localhost (127.0.0.1).
            {probe?.platform === 'macos'
              ? ' Uses Apple container on macOS 26+ (or Podman/Docker as fallback).'
              : probe?.platform === 'windows'
                ? ' Uses lightweight Podman on WSL2 (or Docker as fallback).'
                : probe?.platform === 'linux'
                  ? ' Uses daemonless rootless Podman (or Docker as fallback).'
                  : ''}
          </p>
        </div>
        {hasProbeApi ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={probing || busy}
            onClick={() => void runProbe()}
          >
            <RefreshCw className={cn('size-3', probing && 'animate-spin')} aria-hidden="true" />
            Re-check runtimes
          </Button>
        ) : null}
      </div>

      {probeError ? (
        <p role="alert" className="text-destructive">{probeError}</p>
      ) : null}

      {probing && !probe ? (
        <div className="flex items-center gap-2 text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
          <span>Checking available container runtimes…</span>
        </div>
      ) : !hasProbeApi && !probe ? (
        <p className="text-muted-foreground">
          Open Ember on the desktop to inspect local container runtimes and create a container.
        </p>
      ) : probe && selectedEntry ? (
        <>
          {/* Runtime readiness banner */}
          <div className="space-y-2 rounded-md border bg-background/80 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <ShieldCheck
                  className={cn(
                    'size-3.5',
                    selectedEntry.running ? 'text-emerald-500' : 'text-muted-foreground'
                  )}
                  aria-hidden="true"
                />
                <span className="font-medium text-foreground">{selectedEntry.label}</span>
                {selectedEntry.recommended ? (
                  <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                    Recommended
                  </span>
                ) : null}
                <span
                  className={cn(
                    'rounded px-1.5 py-0.5 text-[10px] font-medium',
                    selectedEntry.running
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                      : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                  )}
                >
                  {selectedEntry.running ? 'Ready' : selectedEntry.installed ? 'Stopped' : 'Not installed'}
                </span>
                {selectedEntry.version ? (
                  <span className="text-[11px] text-muted-foreground">{selectedEntry.version}</span>
                ) : null}
              </div>

              {selectedEntry.installed && !selectedEntry.running && selectedEntry.canStart ? (
                <Button
                  type="button"
                  size="xs"
                  disabled={probing || busy}
                  onClick={() => void handleStartRuntime()}
                >
                  {startingRuntime ? (
                    <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                  ) : (
                    <Play className="size-3" aria-hidden="true" />
                  )}
                  {startingRuntime ? 'Starting…' : `Start ${selectedEntry.label}`}
                </Button>
              ) : null}
            </div>
            <p className="text-muted-foreground">{selectedEntry.detail}</p>

            {!selectedEntry.installed && installCmd ? (
              <div className="space-y-1 rounded bg-muted/50 p-2">
                <p className="text-[11px] text-muted-foreground">
                  Install the recommended lightweight runtime for this device, then choose Re-check runtimes:
                </p>
                <div className="flex items-center gap-2 font-mono text-[11px]">
                  <code className="min-w-0 flex-1 break-all">{installCmd}</code>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      void copyText(installCmd).then((ok) => {
                        if (!ok || !mounted.current) return;
                        setCopiedCmd(true);
                        window.setTimeout(() => {
                          if (mounted.current) setCopiedCmd(false);
                        }, 1_800);
                      });
                    }}
                  >
                    {copiedCmd ? <Check className="size-3" aria-hidden="true" /> : <Copy className="size-3" aria-hidden="true" />}
                    {copiedCmd ? 'Copied' : 'Copy'}
                  </Button>
                </div>
              </div>
            ) : null}
          </div>

          <form onSubmit={(event) => void handleCreate(event)} className="space-y-3.5">
            <div className="space-y-1">
              <label htmlFor="container-label" className="font-medium text-foreground">
                Container name
              </label>
              <Input
                id="container-label"
                value={label}
                onChange={(event) => {
                  setLabel(event.target.value);
                  if (errorMessage) setErrorMessage('');
                }}
                placeholder="Sandbox"
                maxLength={40}
                disabled={busy}
                className="h-8 text-xs"
              />
            </div>

            <div className="space-y-1.5">
              <span className="font-medium text-foreground">Tools included</span>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="group" aria-label="Tools included">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setPreset('developer')}
                  aria-pressed={preset === 'developer'}
                  className={cn(
                    'flex cursor-pointer flex-col rounded-md border p-2.5 text-left transition-colors',
                    preset === 'developer' ? 'border-highlight bg-highlight/5' : 'bg-background hover:bg-muted/40'
                  )}
                >
                  <span className="font-medium text-foreground">Developer &amp; research (Recommended)</span>
                  <span className="mt-0.5 text-[11px] text-muted-foreground">
                    bun, uv, Python 3, Node.js, git, ripgrep, fd, jq, sqlite3, pandoc, poppler PDF tools
                  </span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setPreset('minimal')}
                  aria-pressed={preset === 'minimal'}
                  className={cn(
                    'flex cursor-pointer flex-col rounded-md border p-2.5 text-left transition-colors',
                    preset === 'minimal' ? 'border-highlight bg-highlight/5' : 'bg-background hover:bg-muted/40'
                  )}
                >
                  <span className="font-medium text-foreground">Minimal</span>
                  <span className="mt-0.5 text-[11px] text-muted-foreground">
                    Smallest image: bash, git, curl, jq, ripgrep, and Kiln
                  </span>
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="font-medium text-foreground">Workspace</span>
              <div className="flex flex-wrap gap-2" role="group" aria-label="Workspace">
                <Button
                  type="button"
                  size="xs"
                  variant={workspaceMode === 'isolated' ? 'secondary' : 'outline'}
                  aria-pressed={workspaceMode === 'isolated'}
                  disabled={busy}
                  onClick={() => {
                    setWorkspaceMode('isolated');
                    if (errorMessage) setErrorMessage('');
                  }}
                >
                  Isolated workspace (no host files)
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant={workspaceMode === 'folder' ? 'secondary' : 'outline'}
                  aria-pressed={workspaceMode === 'folder'}
                  disabled={busy}
                  onClick={() => {
                    setWorkspaceMode('folder');
                    if (errorMessage) setErrorMessage('');
                  }}
                >
                  Mount a host folder
                </Button>
              </div>
              {workspaceMode === 'folder' ? (
                <div className="space-y-2 pt-1">
                  <div className="flex items-center gap-2">
                    <Input
                      value={workspaceHostPath}
                      onChange={(event) => {
                        setWorkspaceHostPath(event.target.value);
                        if (errorMessage) setErrorMessage('');
                      }}
                      placeholder="/path/to/project"
                      disabled={busy}
                      className="h-8 flex-1 font-mono text-xs"
                      aria-label="Host folder to mount at /workspace"
                    />
                    {typeof window !== 'undefined' && window.ember?.pickContainerFolder ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void handlePickFolder()}
                      >
                        <FolderOpen className="size-3.5" aria-hidden="true" />
                        Browse
                      </Button>
                    ) : null}
                  </div>
                  <label className={cn('flex items-center gap-2 text-[11px] text-muted-foreground', busy ? 'cursor-not-allowed opacity-60' : 'cursor-pointer')}>
                    <input
                      type="checkbox"
                      checked={workspaceReadOnly}
                      onChange={(event) => setWorkspaceReadOnly(event.target.checked)}
                      disabled={busy}
                      className="accent-highlight"
                    />
                    <span>Mount folder read-only so the container cannot modify host files</span>
                  </label>
                </div>
              ) : null}
            </div>

            {/* Credential passthrough (explicitly toggleable) */}
            <div className="space-y-2 rounded-md border bg-background/70 p-3">
              <div className="flex items-center gap-1.5 font-medium text-foreground">
                <KeyRound className="size-3.5 text-muted-foreground" aria-hidden="true" />
                <span>Basic credential passthrough</span>
              </div>
              <p className="text-[11px] text-muted-foreground">
                Copied once into the container’s private volume (mode 0600, never passed as environment variables). Uncheck any item to keep the container completely separate.
              </p>
              <div className="space-y-1.5 pt-0.5">
                <label className={cn('flex items-start gap-2', busy || !probe.availableCredentials.providers ? 'cursor-not-allowed opacity-60' : 'cursor-pointer')}>
                  <input
                    type="checkbox"
                    checked={passProviders}
                    onChange={(event) => {
                      touchedCredentials.current.providers = true;
                      setPassProviders(event.target.checked);
                    }}
                    disabled={busy || !probe.availableCredentials.providers}
                    className="mt-0.5 accent-highlight"
                  />
                  <span>
                    <span className="font-medium text-foreground">Model provider credentials</span>{' '}
                    <span className="text-muted-foreground">
                      {probe.availableCredentials.providers
                        ? '(from this computer’s local Kiln so bots can chat immediately)'
                        : '(no local Kiln provider credentials found on this computer)'}
                    </span>
                  </span>
                </label>
                <label className={cn('flex items-start gap-2', busy || !probe.availableCredentials.gitIdentity ? 'cursor-not-allowed opacity-60' : 'cursor-pointer')}>
                  <input
                    type="checkbox"
                    checked={passGitIdentity}
                    onChange={(event) => {
                      touchedCredentials.current.gitIdentity = true;
                      setPassGitIdentity(event.target.checked);
                    }}
                    disabled={busy || !probe.availableCredentials.gitIdentity}
                    className="mt-0.5 accent-highlight"
                  />
                  <span>
                    <span className="font-medium text-foreground">Git author name &amp; email</span>{' '}
                    <span className="text-muted-foreground">
                      {probe.availableCredentials.gitIdentity
                        ? '(author metadata only — never copies SSH private keys)'
                        : '(no ~/.gitconfig [user] identity found)'}
                    </span>
                  </span>
                </label>
                <label className={cn('flex items-start gap-2', busy || !probe.availableCredentials.ghToken ? 'cursor-not-allowed opacity-60' : 'cursor-pointer')}>
                  <input
                    type="checkbox"
                    checked={passGhToken}
                    onChange={(event) => {
                      touchedCredentials.current.ghToken = true;
                      setPassGhToken(event.target.checked);
                    }}
                    disabled={busy || !probe.availableCredentials.ghToken}
                    className="mt-0.5 accent-highlight"
                  />
                  <span>
                    <span className="font-medium text-foreground">GitHub CLI (gh) token</span>{' '}
                    <span className="text-muted-foreground">
                      {probe.availableCredentials.ghToken
                        ? '(off by default — lets the container push/read GitHub repos via gh)'
                        : '(gh CLI is not signed in on this computer)'}
                    </span>
                  </span>
                </label>
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="font-medium text-foreground">Lifetime</span>
              <div className="flex flex-wrap gap-2" role="group" aria-label="Container lifetime">
                <Button
                  type="button"
                  size="xs"
                  variant={lifetime === 'persistent' ? 'secondary' : 'outline'}
                  aria-pressed={lifetime === 'persistent'}
                  disabled={busy}
                  onClick={() => setLifetime('persistent')}
                >
                  Keep running in background
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant={lifetime === 'ember' ? 'secondary' : 'outline'}
                  aria-pressed={lifetime === 'ember'}
                  disabled={busy}
                  onClick={() => setLifetime('ember')}
                >
                  Stop when Ember quits
                </Button>
              </div>
            </div>

            <details className="rounded-md border bg-background/60 px-3 py-2">
              <summary className="cursor-pointer font-medium text-foreground">
                Advanced (runtime, CPU &amp; memory)
              </summary>
              <div className="mt-2.5 space-y-2.5">
                {probe.runtimes.length > 1 ? (
                  <div className="space-y-1">
                    <span className="text-[11px] font-medium text-muted-foreground">Runtime</span>
                    <div className="flex flex-wrap gap-1.5" role="group" aria-label="Container runtime">
                      {probe.runtimes.map((entry) => (
                        <Button
                          key={entry.runtime}
                          type="button"
                          size="xs"
                          variant={selectedEntry.runtime === entry.runtime ? 'secondary' : 'outline'}
                          aria-pressed={selectedEntry.runtime === entry.runtime}
                          disabled={probing || busy}
                          onClick={() => setRuntime(entry.runtime)}
                        >
                          {entry.label}
                          {entry.running ? ' · Ready' : entry.installed ? ' · Stopped' : ''}
                        </Button>
                      ))}
                    </div>
                  </div>
                ) : null}
                <div className="flex flex-wrap items-center gap-4">
                  <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground" role="group" aria-label="CPUs">
                    <span>CPUs</span>
                    {CPU_OPTIONS.map((count) => (
                      <Button
                        key={count}
                        type="button"
                        size="xs"
                        variant={cpus === count ? 'secondary' : 'outline'}
                        aria-pressed={cpus === count}
                        disabled={busy}
                        onClick={() => setCpus(count)}
                      >
                        {count}
                      </Button>
                    ))}
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground" role="group" aria-label="Memory limit">
                    <span>Memory</span>
                    {MEMORY_OPTIONS_MB.map((mb) => (
                      <Button
                        key={mb}
                        type="button"
                        size="xs"
                        variant={memoryMb === mb ? 'secondary' : 'outline'}
                        aria-pressed={memoryMb === mb}
                        disabled={busy}
                        onClick={() => setMemoryMb(mb)}
                      >
                        {mb / 1024} GB
                      </Button>
                    ))}
                  </div>
                </div>
              </div>
            </details>

            {errorMessage ? (
              <p role="alert" className="text-destructive">{errorMessage}</p>
            ) : null}
            {statusMessage ? (
              <p role="status" className="text-muted-foreground">{statusMessage}</p>
            ) : null}

            <div className="flex items-center gap-2">
              <Button
                type="submit"
                size="sm"
                disabled={probing || busy || !selectedEntry.running || !label.trim() || folderMissing}
              >
                {creating ? (
                  <>
                    <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden="true" />
                    Creating container…
                  </>
                ) : (
                  'Create container'
                )}
              </Button>
            </div>
          </form>
        </>
      ) : null}
    </div>
  );
}
