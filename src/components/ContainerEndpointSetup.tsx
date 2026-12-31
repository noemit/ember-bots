import * as React from 'react';
import {
  Box,
  Check,
  Copy,
  Download,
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
  ContainerProgressEvent,
  ContainerRuntimeKind,
  PiEndpoint,
} from '../types';

type Props = {
  onCreated: (endpoint: PiEndpoint, message: string) => Promise<void> | void;
  initialProbe?: ContainerProbeResult | null;
  existingLabels?: readonly string[];
  /** Streamlined onboarding mode: single Start button with automatic defaults. */
  simple?: boolean;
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
  simple = false,
}: Props) {
  const hasProbeApi =
    typeof window !== 'undefined' && typeof window.ember?.probeContainerRuntimes === 'function';
  const [probing, setProbing] = React.useState(initialProbe === null && hasProbeApi);
  const [probe, setProbe] = React.useState<ContainerProbeResult | null>(initialProbe);
  const [probeError, setProbeError] = React.useState('');
  const [startingRuntime, setStartingRuntime] = React.useState(false);
  const [installingRuntime, setInstallingRuntime] = React.useState(false);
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
  const [memoryMb, setMemoryMb] = React.useState(4096);

  const [passProviders, setPassProviders] = React.useState(initialProbe ? initialProbe.availableCredentials.providers : false);
  const [passGitIdentity, setPassGitIdentity] = React.useState(initialProbe ? initialProbe.availableCredentials.gitIdentity : false);
  const [passGhToken, setPassGhToken] = React.useState(false);
  const [passOllama, setPassOllama] = React.useState(initialProbe ? Boolean(initialProbe.availableCredentials.ollama) : false);

  const [creating, setCreating] = React.useState(false);
  const [statusMessage, setStatusMessage] = React.useState('');
  const [errorMessage, setErrorMessage] = React.useState('');
  const [progressLogs, setProgressLogs] = React.useState<ContainerProgressEvent[]>([]);
  const logBoxRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    const subscribe = window.ember?.onContainerProgress;
    if (!subscribe) return;
    let cancelled = false;
    const unsubscribe = subscribe((event) => {
      if (cancelled) return;
      setProgressLogs((prev) => {
        const next = [...prev, event];
        return next.length > 150 ? next.slice(-150) : next;
      });
      if (event.kind !== 'log') {
        setStatusMessage(event.step);
      }
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  React.useEffect(() => {
    const el = logBoxRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [progressLogs]);

  const mounted = React.useRef(true);
  const probeSeq = React.useRef(0);
  const initializedCredentials = React.useRef(initialProbe !== null);
  const touchedCredentials = React.useRef({ providers: false, gitIdentity: false, ghToken: false, ollama: false });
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
        if (!touchedCredentials.current.ollama) setPassOllama(Boolean(result.availableCredentials.ollama));
      } else {
        if (!result.availableCredentials.providers) setPassProviders(false);
        if (!result.availableCredentials.gitIdentity) setPassGitIdentity(false);
        if (!result.availableCredentials.ghToken) setPassGhToken(false);
        if (!result.availableCredentials.ollama) setPassOllama(false);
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

  const busy = creating || startingRuntime || installingRuntime;
  const canInstallSelected = Boolean(
    selectedEntry &&
      !selectedEntry.installed &&
      selectedEntry.canInstall &&
      typeof window !== 'undefined' &&
      typeof window.ember?.installContainerRuntime === 'function'
  );

  const handleInstallRuntime = async () => {
    if (!selectedEntry || !window.ember?.installContainerRuntime || busy || probing) return;
    setInstallingRuntime(true);
    setErrorMessage('');
    setStatusMessage(`Downloading ${selectedEntry.label} installer…`);
    setProgressLogs([]);
    try {
      const res = await window.ember.installContainerRuntime(selectedEntry.runtime);
      if (!mounted.current) return;
      if (!res.ok) {
        setErrorMessage(res.message);
        setStatusMessage('');
      } else {
        setStatusMessage(res.message);
      }
    } catch {
      if (mounted.current) {
        setErrorMessage(
          `Ember couldn’t download the ${selectedEntry.label} installer right now. Try again, or copy the command shown on screen.`
        );
        setStatusMessage('');
      }
    } finally {
      if (mounted.current) setInstallingRuntime(false);
    }
  };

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
      setErrorMessage('Choose a folder for your container, or switch to Default workspace.');
      return;
    }

    setCreating(true);
    setErrorMessage('');
    setProgressLogs([{ step: `Starting ${preset} container setup with ${selectedEntry.label}…`, kind: 'step' }]);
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
          ollama: passOllama,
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

  const handleQuickStart = async () => {
    if (!window.ember?.createContainerKiln || busy || probing || !selectedEntry) return;
    if (workspaceMode === 'folder' && !workspaceHostPath.trim()) {
      setErrorMessage('Choose or enter a folder on this computer, or switch to Default workspace.');
      return;
    }
    setCreating(true);
    setErrorMessage('');
    setProgressLogs([]);
    try {
      let activeRuntime = selectedEntry;
      if (!activeRuntime.running) {
        if (!activeRuntime.installed || !activeRuntime.canStart || !window.ember.startContainerRuntime) {
          setErrorMessage(activeRuntime.detail || 'Install a container runtime first, then try again.');
          return;
        }
        setProgressLogs((prev) => [...prev, { step: `Starting ${activeRuntime.label}…`, kind: 'step' }]);
        setStatusMessage(`Starting ${activeRuntime.label}…`);
        const started = await window.ember.startContainerRuntime(activeRuntime.runtime);
        if (!mounted.current) return;
        if (!started.ok) {
          setErrorMessage(started.message);
          setStatusMessage('');
          return;
        }
        if (window.ember.probeContainerRuntimes) {
          const refreshed = await window.ember.probeContainerRuntimes();
          if (!mounted.current) return;
          setProbe(refreshed);
          const ready =
            refreshed.runtimes.find((entry) => entry.runtime === activeRuntime.runtime && entry.running) ??
            refreshed.runtimes.find((entry) => entry.running);
          if (!ready) {
            setErrorMessage(`${activeRuntime.label} didn’t finish starting. Try again in a moment.`);
            setStatusMessage('');
            return;
          }
          activeRuntime = ready;
        }
      }

      const trimmed = label.trim() || 'Sandbox';
      setProgressLogs((prev) => [
        ...prev,
        { step: `Preparing ${trimmed} with ${activeRuntime.label}…`, kind: 'step' },
      ]);
      setStatusMessage(
        `Setting up your container with ${activeRuntime.label}… The first build takes 1–3 minutes.`
      );
      const result = await window.ember.createContainerKiln({
        label: trimmed,
        runtime: activeRuntime.runtime,
        preset: 'developer',
        ...(workspaceMode === 'folder'
          ? { workspaceHostPath: workspaceHostPath.trim(), workspaceReadOnly }
          : {}),
        cpus: 2,
        memoryMb: 4096,
        lifetime: 'ember',
        passthrough: {
          providers: true,
          gitIdentity: Boolean(probe?.availableCredentials.gitIdentity),
          ghToken: false,
          ollama: Boolean(probe?.availableCredentials.ollama),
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
        setErrorMessage('Ember couldn’t start your container. Check your container runtime and try again.');
        setStatusMessage('');
      }
    } finally {
      if (mounted.current) setCreating(false);
    }
  };

  const installCmd = selectedEntry?.installCommand ?? probe?.runtimes[0]?.installCommand;
  const folderMissing = workspaceMode === 'folder' && !workspaceHostPath.trim();

  if (simple) {
    const canAutoStart = Boolean(
      selectedEntry && (selectedEntry.running || (selectedEntry.installed && selectedEntry.canStart))
    );
    return (
      <div className="flex flex-col items-start gap-4">
        {probing && !probe ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            <span>Checking your computer…</span>
          </div>
        ) : !hasProbeApi && !probe ? (
          <p className="text-sm text-muted-foreground">
            Open Ember on the desktop to start a container on this computer.
          </p>
        ) : canAutoStart ? (
          <div className="flex w-full flex-col items-start gap-4">
            <div className="w-full space-y-2 text-xs">
              <span className="text-sm font-medium text-foreground">Workspace</span>
              <p className="text-xs text-muted-foreground">
                If you already have folders with projects, pick the parent folder where they all are and you’ll be able to work on them immediately.
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="group" aria-label="Workspace">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setWorkspaceMode('isolated');
                    if (errorMessage) setErrorMessage('');
                  }}
                  aria-pressed={workspaceMode === 'isolated'}
                  className={cn(
                    'flex cursor-pointer flex-col rounded-md border p-3 text-left transition-colors',
                    workspaceMode === 'isolated' ? 'border-highlight bg-highlight/5' : 'bg-background hover:bg-muted/40'
                  )}
                >
                  <span className="text-sm font-medium text-foreground">Default workspace</span>
                  <span className="mt-0.5 text-xs text-muted-foreground">
                    Uses <code className="font-mono">~/ember-workspace</code> on your computer, shared with the container.
                  </span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setWorkspaceMode('folder');
                    if (errorMessage) setErrorMessage('');
                  }}
                  aria-pressed={workspaceMode === 'folder'}
                  className={cn(
                    'flex cursor-pointer flex-col rounded-md border p-3 text-left transition-colors',
                    workspaceMode === 'folder' ? 'border-highlight bg-highlight/5' : 'bg-background hover:bg-muted/40'
                  )}
                >
                  <span className="text-sm font-medium text-foreground">Special Folder</span>
                  <span className="mt-0.5 text-xs text-muted-foreground">
                    Pick the folder for your container. You’ll be able to access these files both on your computer and on the container.
                  </span>
                </button>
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
                      placeholder="Choose a folder or paste its path"
                      disabled={busy}
                      className="h-9 flex-1 font-mono text-xs"
                      aria-label="Folder for your container"
                    />
                    {typeof window !== 'undefined' && window.ember?.pickContainerFolder ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void handlePickFolder()}
                      >
                        <FolderOpen className="size-3.5" aria-hidden="true" />
                        Browse
                      </Button>
                    ) : null}
                  </div>
                  <label className={cn('flex items-center gap-2 text-xs text-muted-foreground', busy ? 'cursor-not-allowed opacity-60' : 'cursor-pointer')}>
                    <input
                      type="checkbox"
                      checked={workspaceReadOnly}
                      onChange={(event) => setWorkspaceReadOnly(event.target.checked)}
                      disabled={busy}
                      className="accent-highlight"
                    />
                    <span>Read-only (your bot can view files in this folder, but cannot change them)</span>
                  </label>
                </div>
              ) : null}
            </div>
            <Button
              type="button"
              size="lg"
              disabled={busy || probing || folderMissing}
              onClick={() => void handleQuickStart()}
            >
              {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Play className="size-4" aria-hidden="true" />}
              {busy ? 'Starting container…' : 'Start'}
            </Button>
          </div>
        ) : (
          <div className="flex w-full flex-col gap-3 rounded-lg border border-border/80 bg-muted/20 p-4 text-sm">
            <p className="text-foreground">
              {selectedEntry?.installed
                ? `${selectedEntry.label} needs to be running before Ember can start your container.`
                : 'A container runtime isn’t installed on this computer yet.'}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {canInstallSelected && selectedEntry ? (
                <Button
                  type="button"
                  size="sm"
                  disabled={probing || busy}
                  onClick={() => void handleInstallRuntime()}
                >
                  {installingRuntime ? (
                    <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Download className="size-3.5" aria-hidden="true" />
                  )}
                  {installingRuntime ? 'Downloading installer…' : `Install ${selectedEntry.label}`}
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={probing || busy}
                onClick={() => void runProbe()}
              >
                <RefreshCw className={cn('size-3.5', probing && 'animate-spin')} aria-hidden="true" />
                Check again
              </Button>
            </div>
            {!selectedEntry?.installed && installCmd ? (
              <div className="space-y-1">
                {canInstallSelected ? (
                  <p className="text-xs text-muted-foreground">Or install with Homebrew:</p>
                ) : null}
                <div className="flex items-center gap-2 rounded-md border bg-background/80 px-3 py-2 font-mono text-xs">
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
        )}

        {probeError ? (
          <p role="alert" className="text-sm text-destructive">{probeError}</p>
        ) : null}
        {errorMessage ? (
          <p role="alert" className="text-sm text-destructive">{errorMessage}</p>
        ) : null}
        {statusMessage ? (
          <p role="status" className="text-sm text-muted-foreground">{statusMessage}</p>
        ) : null}
        {progressLogs.length > 0 ? (
          <div
            ref={logBoxRef}
            data-testid="container-setup-log"
            aria-label="Container setup log"
            className="max-h-48 w-full overflow-y-auto rounded-lg border border-border/70 bg-muted/30 p-3 font-mono text-[11.5px] leading-relaxed"
          >
            {progressLogs.map((entry, idx) => (
              <div
                key={idx}
                className={cn(
                  'break-words',
                  entry.kind === 'log' ? 'text-muted-foreground' : 'font-medium text-foreground'
                )}
              >
                {entry.kind === 'log' ? `  ${entry.step}` : `▸ ${entry.step}`}
              </div>
            ))}
          </div>
        ) : null}
      </div>
    );
  }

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
              ) : canInstallSelected ? (
                <Button
                  type="button"
                  size="xs"
                  disabled={probing || busy}
                  onClick={() => void handleInstallRuntime()}
                >
                  {installingRuntime ? (
                    <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                  ) : (
                    <Download className="size-3" aria-hidden="true" />
                  )}
                  {installingRuntime ? 'Downloading installer…' : `Install ${selectedEntry.label}`}
                </Button>
              ) : null}
            </div>
            <p className="text-muted-foreground">{selectedEntry.detail}</p>

            {!selectedEntry.installed && installCmd ? (
              <div className="space-y-1 rounded bg-muted/50 p-2">
                <p className="text-[11px] text-muted-foreground">
                  {canInstallSelected
                    ? 'Or install with Homebrew, then choose Re-check runtimes:'
                    : 'Install the recommended lightweight runtime for this device, then choose Re-check runtimes:'}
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
                    Chromium (Playwright MCP), bun, uv, Python 3, Node.js, git, ripgrep, fd, jq, sqlite3, pandoc, poppler PDF tools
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
                    Smallest image: Chromium (Playwright MCP), Node.js, bash, git, curl, jq, ripgrep, and Kiln
                  </span>
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="font-medium text-foreground">Workspace</span>
              <p className="text-[11px] text-muted-foreground">
                If you already have folders with projects, pick the parent folder where they all are and you’ll be able to work on them immediately.
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="group" aria-label="Workspace">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setWorkspaceMode('isolated');
                    if (errorMessage) setErrorMessage('');
                  }}
                  aria-pressed={workspaceMode === 'isolated'}
                  className={cn(
                    'flex cursor-pointer flex-col rounded-md border p-2.5 text-left transition-colors',
                    workspaceMode === 'isolated' ? 'border-highlight bg-highlight/5' : 'bg-background hover:bg-muted/40'
                  )}
                >
                  <span className="font-medium text-foreground">Default workspace</span>
                  <span className="mt-0.5 text-[11px] text-muted-foreground">
                    Uses <code className="font-mono">~/ember-workspace</code> on your computer, shared with the container.
                  </span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setWorkspaceMode('folder');
                    if (errorMessage) setErrorMessage('');
                  }}
                  aria-pressed={workspaceMode === 'folder'}
                  className={cn(
                    'flex cursor-pointer flex-col rounded-md border p-2.5 text-left transition-colors',
                    workspaceMode === 'folder' ? 'border-highlight bg-highlight/5' : 'bg-background hover:bg-muted/40'
                  )}
                >
                  <span className="font-medium text-foreground">Special Folder</span>
                  <span className="mt-0.5 text-[11px] text-muted-foreground">
                    Pick the folder for your container. You’ll be able to access these files both on your computer and on the container.
                  </span>
                </button>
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
                      placeholder="Choose a folder or paste its path"
                      disabled={busy}
                      className="h-8 flex-1 font-mono text-xs"
                      aria-label="Folder for your container"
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
                    <span>Read-only (your bot can view files in this folder, but cannot change them)</span>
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
                <label className={cn('flex items-start gap-2', busy ? 'cursor-not-allowed opacity-60' : 'cursor-pointer')}>
                  <input
                    type="checkbox"
                    checked={passOllama}
                    onChange={(event) => {
                      touchedCredentials.current.ollama = true;
                      setPassOllama(event.target.checked);
                    }}
                    disabled={busy}
                    className="mt-0.5 accent-highlight"
                  />
                  <span>
                    <span className="font-medium text-foreground">Use Ollama from this computer</span>{' '}
                    <span className="text-muted-foreground">
                      {probe.availableCredentials.ollama
                        ? '(Ollama detected — Ember bridges this container to your local Ollama automatically)'
                        : '(lets this container use local Ollama models running on this computer via Ember’s local bridge)'}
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
            {progressLogs.length > 0 ? (
              <div
                ref={logBoxRef}
                data-testid="container-setup-log"
                aria-label="Container setup log"
                className="max-h-40 w-full overflow-y-auto rounded-md border border-border/70 bg-background/70 p-2.5 font-mono text-[11px] leading-relaxed"
              >
                {progressLogs.map((entry, idx) => (
                  <div
                    key={idx}
                    className={cn(
                      'break-words',
                      entry.kind === 'log' ? 'text-muted-foreground' : 'font-medium text-foreground'
                    )}
                  >
                    {entry.kind === 'log' ? `  ${entry.step}` : `▸ ${entry.step}`}
                  </div>
                ))}
              </div>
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
