import type { ProjectUsage } from '../lib/projectUsage';
import * as React from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { ArrowRight, Check, CheckCircle2, ChevronDown, CircleAlert, Cpu, FolderOpen, KeyRound, Loader2, PlugZap, RefreshCw, Server, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import OnboardingPrivacy from './OnboardingPrivacy';
import OnboardingUpdates from './OnboardingUpdates';
import YoloLabel from './YoloLabel';
import { useDesktopUpdateSnapshot } from '../hooks/useDesktopUpdateSnapshot';
import Blob from '../blob/Blob';
import { AVATAR_COLOR_COUNT } from '../blob/contrast';
import { seedIdentity } from '../blob/seed';
import { piLoadDirectories, piLoadProviders, type PiProviderInfo } from '../piApi';
import type { ModelList } from '../api';
import ProvidersSettings, { type ProviderTestState, type ProviderValidationSummary } from './ProvidersSettings';
import ProjectPicker, { directoryName } from './ProjectPicker';
import { withInstanceDefaultModel } from '@/lib/instanceDefaultModel';
import { cn } from '@/lib/utils';
import { groupOnboardingModels } from '@/lib/onboardingModels';
import {
  connectedRemote,
  firstIncompleteStep,
  isLocalKiln,
  onboardingModelReady,
  FREE_MODEL_TIP,
  setupComplete,
  stepStates,
  stepsFor,
  type OnboardingSetupRole,
  type OnboardingState,
  type OnboardingStep,
  type OnboardingStepId,
} from '@/lib/onboarding';
import { DEFAULT_MODEL, modelRefKey } from '../types';
import type { BlobStyle, ContainerProbeResult, EmberSettings, EmberSettingsPatch, InstanceDefaults, Instance, PiEndpoint } from '../types';

const LazyModelPicker = React.lazy(() => import('./ModelPicker'));

type Props = {
  open: boolean;
  startAtWelcome?: boolean;
  updateCheckConsent?: EmberSettings['updateCheckConsent'];
  state: OnboardingState;
  projectUsageByInstance?: Record<string, ProjectUsage[]>;
  instanceDefaults: Record<string, InstanceDefaults>;
  modelsByInstance: Record<string, ModelList>;
  onRefreshModels: (instanceId: string, options?: { upstream?: boolean; providers?: readonly string[] }) => void;
  /** The sentence from `localHarnessNotice` when the local host did not start. */
  localProblem: string | null;
  instances: Instance[];
  endpoints: PiEndpoint[];
  onDismiss: (remoteId?: string) => void;
  onRetryLocal: () => Promise<void>;
  onRefreshInstances: (instanceId?: string) => void;
  onChange: (patch: EmberSettingsPatch) => void | Promise<unknown>;
  onStartAgent: (input: { instanceId: string; directory: string | null }) => void;
  initialStepOverride?: OnboardingStepId;
};

const stepIcon = (id: OnboardingStepId) => {
  switch (id) {
    case 'welcome':
      return Sparkles;
    case 'instances':
      return Server;
    case 'setup':
      return PlugZap;
    case 'connection':
      return PlugZap;
    case 'hosts':
      return Cpu;
    case 'providers':
      return KeyRound;
    case 'model':
      return Cpu;
    case 'first-agent':
      return FolderOpen;
    case 'updates':
      return RefreshCw;
    case 'privacy':
      return Sparkles;
  }
};

/**
 * The first-run guide.
 *
 * Local setup needs a model and workspace. A remote client only needs its chosen Kiln
 * to answer and return its bot list. Escape and Finish must land on the same host.
 */
export default function OnboardingWizard({
  open,
  startAtWelcome = false,
  updateCheckConsent,
  state: initialState,
  instanceDefaults = {},
  projectUsageByInstance,
  modelsByInstance,
  onRefreshModels,
  localProblem,
  instances,
  endpoints,
  onDismiss,
  onRetryLocal,
  onRefreshInstances,
  onChange,
  onStartAgent,
  initialStepOverride,
}: Props) {
  const { supportsChecks } = useDesktopUpdateSnapshot();
  const canContainer =
    typeof window !== 'undefined' &&
    window.ember?.capabilities?.containerManagement === true &&
    typeof window.ember?.createContainerKiln === 'function';
  const [setupRole, setSetupRole] = React.useState<OnboardingSetupRole>(() =>
    canContainer && (startAtWelcome || initialStepOverride === 'setup') ? 'container' : 'local'
  );
  const [remoteId, setRemoteId] = React.useState<string>();
  const [containerEndpoint, setContainerEndpoint] = React.useState<PiEndpoint | null>(null);
  const [containerNotice, setContainerNotice] = React.useState<string>('');
  const [sandboxName, setSandboxName] = React.useState('Sandbox');
  const [localName, setLocalName] = React.useState('This computer');
  const [hostsReviewed, setHostsReviewed] = React.useState(false);
  const remote = setupRole === 'remote';
  const isContainer = setupRole === 'container';
  const effectiveEndpoints = React.useMemo(
    () =>
      containerEndpoint && !endpoints.some((endpoint) => endpoint.id === containerEndpoint.id)
        ? [...endpoints, containerEndpoint]
        : endpoints,
    [endpoints, containerEndpoint]
  );
  const host = remote ? connectedRemote(remoteId, effectiveEndpoints, instances) : undefined;
  const containerHost = isContainer && containerEndpoint
    ? instances.find(
        (instance) =>
          instance.id === containerEndpoint.id &&
          instance.kind === 'pi' &&
          instance.status === 'ready'
      )
    : undefined;
  const target = remote
    ? host?.id ?? null
    : isContainer
      ? containerHost?.id ?? null
      : initialState.targetInstanceId;
  const state = { ...initialState, targetInstanceId: target };
  const models = React.useMemo(() => modelsByInstance[target ?? '']?.models ?? [], [modelsByInstance, target]);
  const steps = stepsFor(state, supportsChecks, setupRole);
  const initialStep: OnboardingStepId = initialStepOverride ?? (startAtWelcome ? 'welcome' : firstIncompleteStep(state));
  const [active, setActive] = React.useState<OnboardingStepId>(initialStep);
  const [retrying, setRetrying] = React.useState(false);
  const returnFocus = React.useRef<HTMLElement | null>(null);
  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const activeStepButton = React.useRef<HTMLButtonElement | null>(null);
  const marks = stepStates(state, remote ? null : localProblem);
  const [projectChoice, setProjectChoice] = React.useState<{ instanceId: string | null; directory: string }>({ instanceId: null, directory: '' });
  const project = projectChoice.instanceId === target ? projectChoice.directory : '';
  const setProject = (directory: string) => setProjectChoice({ instanceId: target, directory });
  const defaultModel = target ? instanceDefaults[target]?.model : undefined;
  const [providerCatalog, setProviderCatalog] = React.useState<{ id: string; providers: PiProviderInfo[] } | null>(null);
  const [providerTestStates, setProviderTestStates] = React.useState<Record<string, Record<string, ProviderTestState>>>({});
  const [providerValidation, setProviderValidation] = React.useState<Record<string, ProviderValidationSummary>>({});
  const targetInstance = instances.find((instance) => instance.id === target);
  const kind = targetInstance?.kind;
  const ready = targetInstance?.status === 'ready';
  const activeCatalog = target && providerCatalog?.id === target ? providerCatalog.providers : null;
  const groupedModels = React.useMemo(
    () => groupOnboardingModels(models, activeCatalog, targetInstance?.kind === 'pi'),
    [models, activeCatalog, targetInstance?.kind]
  );
  const visibleModels = React.useMemo(
    () => groupedModels.flatMap((group) => group.models),
    [groupedModels]
  );
  const hasExternalProvider = models.some((model) => model.providerID === 'ollama' || model.providerID === 'lmstudio');
  const providersReady = Boolean(target && targetInstance?.status === 'ready' && (
    (providerCatalog?.id === target && providerCatalog.providers.some((provider) => provider.credential || provider.envVar || provider.custom)) ||
    hasExternalProvider ||
    targetInstance?.kind !== 'pi'
  ));
  const modelReady = providersReady && onboardingModelReady(defaultModel, visibleModels);
  const validation = target ? providerValidation[target] : undefined;
  const hasVisibleProviders = providersReady && (validation ? validation.discoveredCount > 0 : true);
  const providerValidationReady =
    hasVisibleProviders &&
    (targetInstance?.kind !== 'pi' ||
      (validation?.validatedCount ?? 0) > 0 ||
      (validation?.unsupportedCount ?? 0) > 0);
  const workspace = target ? instanceDefaults[target]?.workspaceDirectory : undefined;
  const [location, setLocation] = React.useState<{ id: string; saved?: string; folder?: string }>();
  const checked = location && location.id === target && location.saved === workspace ? location : undefined;
  const folder = checked?.folder;
  const workspaceReady = isContainer ? Boolean(containerHost) : Boolean(folder && workspace === folder);
  const connected = remote
    ? Boolean(ready && host && state.loadedSessionLists.includes(host.id))
    : isContainer
      ? Boolean(containerHost)
      : ready;
  const complete = setupComplete(setupRole, connected, modelReady, workspaceReady);
  const canDismiss = !startAtWelcome || complete;
  const dismiss = () => onDismiss(connected ? (host?.id ?? containerHost?.id) : undefined);
  const [saving, setSaving] = React.useState(false);
  const [saveFailed, setSaveFailed] = React.useState(false);
  const [modelPickerOpen, setModelPickerOpen] = React.useState(false);
  const modelSelect = React.useRef<HTMLButtonElement>(null);
  const showModel = providersReady && !modelReady;
  React.useEffect(() => {
    if (!open || !target || !ready || kind !== 'pi' || providerCatalog?.id === target) return;
    let current = true;
    void piLoadProviders(target).then((loaded) => {
      if (current && loaded) setProviderCatalog({ id: target, providers: loaded.providers });
    }).catch(() => undefined);
    return () => { current = false; };
  }, [open, target, ready, kind, providerCatalog?.id]);
  React.useEffect(() => {
    if (active === 'model' && showModel) {
      modelSelect.current?.focus({ preventScroll: true });
      modelSelect.current?.parentElement?.scrollIntoView({ block: 'start' });
    }
  }, [active, showModel, target]);
  React.useEffect(() => {
    if (active !== 'first-agent' || !target || !ready || checked) return;
    let current = true;
    const suggest = async () => {
      if (kind !== 'pi') return workspace;
      if (!workspace && target === 'pi:local' && window.ember.suggestWorkspace) {
        return (await window.ember.suggestWorkspace()) ?? undefined;
      }
      const listing = await piLoadDirectories(target, workspace, workspace ? 'computer' : 'workspace');
      return listing?.path ? workspace || listing.path : undefined;
    };
    void suggest().catch(() => undefined).then(folder => {
      if (current) setLocation({ id: target, saved: workspace, folder });
    });
    return () => { current = false; };
  }, [active, target, kind, ready, workspace, checked]);
  if (remote) marks.connection = connected ? { kind: 'done' } : { kind: 'pending' };
  if (isContainer) {
    marks.connection = containerHost ? { kind: 'done' } : { kind: 'pending' };
    marks.hosts = hostsReviewed ? { kind: 'done' } : { kind: 'pending' };
  }
  if (updateCheckConsent === 'allowed' || updateCheckConsent === 'declined') marks.updates = { kind: 'done' };
  if (providerValidationReady) marks.providers = { kind: 'done' };
  if (modelReady) marks.model = { kind: 'done' };
  if (workspaceReady) marks['first-agent'] = { kind: 'done' };

  const hasOpened = React.useRef(false);
  React.useEffect(() => {
    if (!open) { hasOpened.current = false; return; }
    if (hasOpened.current) return;
    hasOpened.current = true;
    setActive(initialStep);
  }, [open, initialStep]);

  React.useEffect(() => {
    if (!open) return;
    activeStepButton.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [open, active]);

  if (!open) return null;

  // If Retry brings the local Kiln back, its recovery step disappears.
  const current = active === 'connection' && setupRole === 'local' && state.localReady ? 'providers' : active;
  const index = Math.max(0, steps.findIndex((step) => step.id === current));
  const step = steps[index] ?? steps[0];
  const last = index === steps.length - 1;
  const localEndpoint = effectiveEndpoints.find((entry) => entry.id === 'pi:local') ?? null;
  const localInstance = instances.find((instance) => isLocalKiln(instance));
  const localHostReady = Boolean(localInstance && localInstance.status === 'ready');
  const namingHosts = step.id === 'hosts';
  const hostNamesValid = Boolean(sandboxName.trim() && localName.trim());

  const allowed = (id: OnboardingStepId) => {
    if (id === 'welcome' || id === 'setup' || id === 'connection') return true;
    if (id === 'hosts') return Boolean(containerHost);
    if (id === 'providers') return isContainer ? Boolean(containerHost && hostNamesValid) : ready;
    if (id === 'model') return providerValidationReady;
    if (id === 'first-agent') return modelReady;
    return complete;
  };
  const choosingFolder = step.id === 'first-agent';
  const following = steps[index + 1];
  const canAdvance = !saving && (choosingFolder ? modelReady && !!folder :
    namingHosts ? Boolean(containerHost && hostNamesValid) :
    following ? allowed(following.id) : complete);
  const next = async () => {
    if (!canAdvance) return;
    if (namingHosts && containerEndpoint) {
      const nextSandbox = sandboxName.trim() || containerEndpoint.label;
      const nextLocal = localName.trim() || 'This computer';
      const sandboxChanged = nextSandbox !== containerEndpoint.label;
      const currentLocalLabel = localEndpoint?.label ?? localInstance?.label ?? 'This computer';
      const localChanged = nextLocal !== currentLocalLabel;
      if (sandboxChanged || localChanged) {
        setSaving(true);
        try {
          let updatedEndpoints = effectiveEndpoints.map((entry) => {
            if (entry.id === containerEndpoint.id) return { ...entry, label: nextSandbox };
            if (entry.id === 'pi:local' && localChanged) return { ...entry, label: nextLocal };
            return entry;
          });
          if (sandboxChanged && !updatedEndpoints.some((entry) => entry.id === containerEndpoint.id)) {
            updatedEndpoints = [...updatedEndpoints, { ...containerEndpoint, label: nextSandbox }];
          }
          await onChange({ piEndpoints: updatedEndpoints });
          setContainerEndpoint((prev) => (prev ? { ...prev, label: nextSandbox } : prev));
          onRefreshInstances();
        } finally {
          setSaving(false);
        }
      }
      setHostsReviewed(true);
    }
    if (choosingFolder && target && folder && !workspaceReady) {
      setSaving(true);
      setSaveFailed(false);
      try {
        await onChange({ instanceDefaults: { ...instanceDefaults, [target]: { ...instanceDefaults[target], workspaceDirectory: folder } } });
        setLocation({ id: target, saved: folder, folder });
      } catch {
        setSaveFailed(true);
        return;
      } finally { setSaving(false); }
    }
    if (following) setActive(following.id);
    else if (remote) dismiss();
    else if (target && modelReady && workspaceReady && (workspace || isContainer)) {
      onStartAgent({ instanceId: target, directory: project || workspace || '/workspace' });
    }
  };

  const retry = async () => {
    setRetrying(true);
    try { await onRetryLocal(); } finally { setRetrying(false); }
  };

  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && canDismiss && !saving) dismiss();
      }}
    >
      <DialogPrimitive.Content
        ref={contentRef}
        aria-modal="true"
        aria-labelledby="onboarding-title"
        data-testid="onboarding"
        onEscapeKeyDown={(event) => {
          if (!canDismiss) event.preventDefault();
        }}
        onInteractOutside={(event) => event.preventDefault()}
        onOpenAutoFocus={(event) => {
          if (typeof document !== 'undefined') {
            returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          }
          event.preventDefault();
          contentRef.current?.focus({ preventScroll: true });
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (typeof document !== 'undefined' && document.activeElement && document.activeElement !== document.body) {
            return;
          }
          const previous = returnFocus.current;
          if (previous?.isConnected && previous !== document.body) previous.focus();
        }}
        className="fixed inset-0 z-50 isolate overflow-hidden bg-background text-base outline-none"
      >
        <DialogPrimitive.Title id="onboarding-title" className="sr-only">
          Setting up Ember
        </DialogPrimitive.Title>
        <DialogPrimitive.Description asChild>
          <span className="sr-only">Set up Ember here or connect to your bots on another computer or container.</span>
        </DialogPrimitive.Description>
        <div data-testid="onboarding-surface" className="flex h-full w-full flex-col">
          {step.id !== 'welcome' ? (
            <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2 border-b border-border/60 bg-background pl-4 pr-6 pb-3.5 pt-7 md:flex-nowrap md:gap-4 md:pl-6 md:pr-10 md:pb-[26px] md:pt-[42px]">
              <span className="text-base text-muted-foreground">
                Step {index + 1} of {steps.length}
              </span>
            </div>
          ) : null}

          <div className="flex min-h-0 flex-1 flex-col md:flex-row">
            {/* The plan, not tabs: a tick means done, a dot means not yet, and a warning is the one
                step whose failure changes what the rest of the list means. Shown after the first choice. */}
            {step.id !== 'welcome' && step.id !== 'setup' ? (
              <ol
                className="flex w-full flex-none flex-row gap-1.5 overflow-x-auto border-b border-border/60 bg-background px-3 py-2 md:w-[240px] md:flex-col md:gap-0.5 md:overflow-y-auto md:overflow-x-hidden md:border-r md:border-b-0 md:p-3 lg:w-[260px]"
                aria-label="Setup steps"
              >
                {steps.map((entry: OnboardingStep, position) => {
                  const mark = marks[entry.id];
                  const Icon = stepIcon(entry.id);
                  const current = entry.id === step.id;
                  return (
                    <li key={entry.id} className="flex-none md:w-full">
                      <button
                        ref={current ? activeStepButton : undefined}
                        type="button"
                        disabled={saving || ((startAtWelcome || remote) && !allowed(entry.id))}
                        onClick={() => setActive(entry.id)}
                        aria-current={current ? 'step' : undefined}
                        className={cn(
                          'flex items-center gap-2 whitespace-nowrap rounded-full px-3 py-1.5 text-left transition-colors disabled:opacity-55 md:w-full md:items-center md:whitespace-normal md:rounded-md md:px-2.5 md:py-2',
                          current ? 'bg-muted' : 'hover:bg-background/60'
                        )}
                      >
                        <span className="flex-none">
                          {mark.kind === 'done' ? (
                            <Check className="size-3.5 text-success" />
                          ) : mark.kind === 'failed' ? (
                            <CircleAlert className="size-3.5 text-destructive" />
                          ) : (
                            <Icon className={cn('size-3.5', current ? 'text-foreground' : 'text-muted-foreground')} />
                          )}
                        </span>
                        <span className={cn('min-w-0 text-base', current ? 'font-medium text-foreground' : 'text-muted-foreground')}>
                          {position + 1}. {entry.title}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ol>
            ) : null}

            <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background/50">
              <div key={step.id} className="min-h-0 flex-1 overflow-y-auto px-4 py-5 md:px-8 md:py-7">
                {step.id === 'welcome' ? (
                  <Welcome
                    canContainer={canContainer}
                    localReady={initialState.localReady}
                    onChooseManually={() => setActive('setup')}
                  />
                ) : null}

                {step.id === 'instances' ? (
                  <div className="mx-auto max-w-3xl">
                    <InstancesOverview />
                  </div>
                ) : null}

                {step.id === 'setup' ? (
                  <div className="mx-auto max-w-3xl">
                    <SetupChoice
                      setupRole={setupRole}
                      canContainer={canContainer}
                      onSelectRole={(role) => setSetupRole(role)}
                    />
                  </div>
                ) : null}

                {step.id === 'connection' && remote ? (
                  <RemoteConnection
                    selected={effectiveEndpoints.find(endpoint => endpoint.id === remoteId)}
                    host={host}
                    loaded={connected}
                    onSelect={setRemoteId}
                    endpoints={effectiveEndpoints}
                    instances={instances}
                    onChange={onChange}
                    onRefresh={onRefreshInstances}
                  />
                ) : null}

                {step.id === 'connection' && isContainer ? (
                  <ContainerConnection
                    selected={containerEndpoint}
                    host={containerHost}
                    notice={containerNotice}
                    endpoints={effectiveEndpoints}
                    instances={instances}
                    onSelect={(endpoint, message) => {
                      setContainerEndpoint(endpoint);
                      setContainerNotice(message);
                      if (endpoint) {
                        setSandboxName(endpoint.label);
                        setLocalName(localEndpoint?.label ?? localInstance?.label ?? 'This computer');
                        const existingDefaults = instanceDefaults[endpoint.id];
                        const needsBypass = existingDefaults?.bypass !== true;
                        const needsWorkspace = !existingDefaults?.workspaceDirectory;
                        if (needsBypass || needsWorkspace) {
                          void onChange({
                            instanceDefaults: {
                              ...instanceDefaults,
                              [endpoint.id]: {
                                ...existingDefaults,
                                ...(needsWorkspace ? { workspaceDirectory: '/workspace' } : {}),
                                ...(needsBypass ? { bypass: true } : {}),
                              },
                            },
                          });
                        }
                        onRefreshInstances();
                      }
                    }}
                  />
                ) : null}

                {step.id === 'hosts' && isContainer ? (
                  <ContainerAndLocalHosts
                    sandboxName={sandboxName}
                    localName={localName}
                    onSandboxNameChange={setSandboxName}
                    onLocalNameChange={setLocalName}
                    sandboxReady={Boolean(containerHost)}
                    localReady={localHostReady}
                    localProblem={localProblem}
                    retryingLocal={retrying}
                    onRetryLocal={retry}
                  />
                ) : null}

                {step.id === 'connection' && setupRole === 'local' ? (
                  <LocalRecovery
                    problem={localProblem}
                    retrying={retrying}
                    onRetry={retry}
                    onConnect={() => setSetupRole('remote')}
                  />
                ) : null}

                {step.id === 'providers' ? (
                  !target ? (
                    <div className="mb-6 flex max-w-xl flex-col items-start gap-3 text-muted-foreground" data-testid="onboarding-providers-disconnected">
                      <h3 className="text-base font-semibold text-foreground">Connect a Kiln first</h3>
                      <p className="leading-relaxed">
                        Kiln isn’t connected yet, so Ember can’t list providers or models here. Retry the included Kiln on this computer or connect another host in Where to run Kiln.
                      </p>
                      <Button variant="secondary" onClick={() => setActive('connection')}>Where to run Kiln</Button>
                    </div>
                  ) : (
                    <Providers
                      instanceDefaults={instanceDefaults}
                      state={state}
                      endpoints={effectiveEndpoints}
                      instances={instances}
                      isContainer={isContainer}
                      onRefreshInstances={onRefreshInstances}
                      onRefreshModels={onRefreshModels}
                      onProviderCatalog={(id, providers) => setProviderCatalog({ id, providers })}
                      initialTestStates={target ? providerTestStates[target] : undefined}
                      onTestStatesChange={(id, states) => setProviderTestStates((prev) => (prev[id] === states ? prev : { ...prev, [id]: states }))}
                      onValidationChange={(id, summary) => setProviderValidation((prev) => {
                        const existing = prev[id];
                        if (
                          existing &&
                          existing.discoveredCount === summary.discoveredCount &&
                          existing.validatedCount === summary.validatedCount &&
                          existing.untestedCount === summary.untestedCount &&
                          existing.testingCount === summary.testingCount &&
                          existing.failedCount === summary.failedCount &&
                          existing.unsupportedCount === summary.unsupportedCount
                        ) {
                          return prev;
                        }
                        return { ...prev, [id]: summary };
                      })}
                      providersReady={hasVisibleProviders}
                      providerValidationReady={providerValidationReady}
                      hasExternalProvider={hasExternalProvider}
                      onConnected={() => undefined}
                    />
                  )
                ) : null}

                {step.id === 'model' ? (
                  !target ? (
                    <div className="mb-6 flex max-w-xl flex-col items-start gap-3 text-muted-foreground" data-testid="onboarding-model-disconnected">
                      <h3 className="text-base font-semibold text-foreground">Connect a Kiln first</h3>
                      <p className="leading-relaxed">
                        Kiln isn’t connected yet, so Ember can’t list models here. Retry the included Kiln on this computer or connect another host in Where to run Kiln.
                      </p>
                      <Button variant="secondary" onClick={() => setActive('connection')}>Where to run Kiln</Button>
                    </div>
                  ) : !providersReady ? (
                    <div className="mb-6 flex max-w-xl flex-col items-start gap-3 text-muted-foreground" data-testid="onboarding-model-no-providers">
                      <h3 className="text-base font-semibold text-foreground">Choose an AI provider first</h3>
                      <p className="leading-relaxed">
                        Add at least one AI provider before choosing a default model.
                      </p>
                      <Button variant="secondary" onClick={() => setActive('providers')}>Choose an AI provider</Button>
                    </div>
                  ) : (
                    <div className="flex max-w-xl flex-col gap-4">
                      <h3 className="text-xl font-semibold">Choose a default model</h3>
                      {modelReady ? (
                        <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-card p-4">
                          <Check className="size-5 text-success" />
                          <div className="mr-auto min-w-0">
                            <p className="text-sm text-muted-foreground">{groupedModels.find(group => group.providerId === defaultModel?.providerID)?.label}</p>
                            <strong>{visibleModels.find(m => modelRefKey(m) === modelRefKey(defaultModel!))?.label}</strong>
                          </div>
                          <Button variant="secondary" onClick={() => setModelPickerOpen(true)}>Change model</Button>
                        </div>
                      ) : (
                        <div className="flex flex-col gap-3 rounded-xl border border-border/80 bg-card/60 p-4 shadow-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <label htmlFor="onboarding-default-model" className="text-base font-semibold">
                              Default model for {targetInstance?.id === 'pi:local' ? 'this computer' : targetInstance?.label ?? 'this computer'}
                            </label>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="shrink-0 text-muted-foreground hover:text-foreground"
                              onClick={() => { if (target) onRefreshModels(target); }}
                              disabled={!target}
                            >
                              <RefreshCw className="size-3.5" />
                              Refresh models
                            </Button>
                          </div>
                          <p className="text-base text-muted-foreground">New bots on this computer will start with this model. Existing bots keep their models.</p>
                          <button
                            ref={modelSelect}
                            id="onboarding-default-model"
                            type="button"
                            aria-haspopup="dialog"
                            aria-expanded={modelPickerOpen}
                            onClick={() => setModelPickerOpen(true)}
                            className="flex h-10 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-input bg-background px-3 text-left text-base shadow-xs transition-colors hover:bg-muted/40 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                          >
                            <span className={cn('truncate', !defaultModel && 'text-muted-foreground')}>
                              {defaultModel && !modelReady
                                ? `${modelRefKey(defaultModel)} (unavailable)`
                                : 'Choose a default model'}
                            </span>
                            <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                          </button>
                          <p className="text-base text-muted-foreground">Choose an available model, then select Next. If a model is missing, refresh models or go back to connect another provider.</p>
                        </div>
                      )}
                      {modelPickerOpen && target ? (
                        <React.Suspense fallback={null}>
                          <LazyModelPicker
                            open={modelPickerOpen}
                            instanceId={target}
                            instanceLabel={targetInstance?.id === 'pi:local' ? 'This computer' : targetInstance?.label}
                            models={visibleModels}
                            recentModels={[]}
                            value={defaultModel ? modelRefKey(defaultModel) : DEFAULT_MODEL}
                            variant={instanceDefaults[target]?.variant ?? ''}
                            defaultModelId={null}
                            instanceDefaultModelId={defaultModel ? modelRefKey(defaultModel) : null}
                            collapseProviders
                            requireConcreteModel
                            confirmLabel="Use as default"
                            onOpenChange={setModelPickerOpen}
                            onRefresh={() => { if (target) onRefreshModels(target); }}
                            onAddProviders={() => { setModelPickerOpen(false); setActive('providers'); }}
                            onSelect={(key, variant) => {
                              const model = visibleModels.find((entry) => modelRefKey(entry) === key)
                                ?? models.find((entry) => modelRefKey(entry) === key);
                              if (!target || !model) return;
                              const next = withInstanceDefaultModel(instanceDefaults[target], model);
                              onChange({
                                instanceDefaults: {
                                  ...instanceDefaults,
                                  [target]: { ...next, ...(variant ? { variant } : {}) },
                                },
                              });
                            }}
                          />
                        </React.Suspense>
                      ) : null}
                    </div>
                  )
                ) : null}

                {step.id === 'first-agent' ? (
                  <FirstAgent
                    key={state.targetInstanceId}
                    instanceDefaults={instanceDefaults}
                    projectUsageByInstance={projectUsageByInstance}
                    state={state}
                    instances={instances}
                    folder={folder}
                    checked={!!checked}
                    onChoose={directory => {
                      if (!target) return;
                      setProject('');
                      setLocation({ id: target, saved: workspace, folder: directory });
                    }}
                    onGoToConnection={() => setActive('connection')}
                    project={project}
                    setProject={setProject}
                  />
                ) : null}
                {step.id === 'updates' ? <OnboardingUpdates consent={updateCheckConsent} onChoose={choice => onChange({ updateCheckConsent: choice })} /> : null}
                {step.id === 'privacy' ? <OnboardingPrivacy /> : null}
              </div>

              <div className="flex flex-wrap items-center gap-2 border-t border-border/60 bg-background/65 px-4 py-3 backdrop-blur-xl md:flex-nowrap md:px-6 md:py-4">
                {index > 0 ? (
                  <Button
                    variant="ghost"
                    onClick={() => setActive(steps[Math.max(0, index - 1)]?.id ?? 'welcome')}
                    disabled={saving}
                  >
                    Back
                  </Button>
                ) : null}
                <div className="flex-1" />
                {saveFailed && choosingFolder ? <span className="max-sm:order-first max-sm:w-full" role="alert">Ember could not save this workspace. Try again or choose another folder.</span> : null}
                {remote && !connected && (step.id === 'updates' || last) ? (
                  <Button variant="secondary" onClick={() => setActive('connection')}>Check connection</Button>
                ) : null}
                {!remote && !canAdvance && !saving && (step.id !== 'connection' || isContainer) ? <span className="text-sm text-muted-foreground max-sm:order-first max-sm:w-full max-sm:text-right">
                  {step.id === 'connection' && isContainer
                    ? containerEndpoint
                      ? `Waiting for ${containerEndpoint.label} to finish starting…`
                      : <>Select <em>Start</em> to create your container before moving on to the next step.</>
                    : step.id === 'hosts'
                      ? 'Enter a name for both computers to continue.'
                    : !target
                    ? 'Connect a computer first.'
                    : !hasVisibleProviders
                      ? 'Please add a provider to continue.'
                      : !providerValidationReady
                        ? (validation?.testingCount ?? 0) > 0
                          ? 'Validating provider…'
                          : (validation?.untestedCount ?? 1) > 0
                            ? 'Please test a provider to continue.'
                            : 'Fix or add a working provider to continue.'
                        : !modelReady
                          ? 'Choose a default model to continue.'
                          : 'Choose a workspace to continue.'}
                </span> : null}
                {canDismiss ? (
                  <Button variant="ghost" onClick={dismiss} disabled={saving}>
                    Skip for now
                  </Button>
                ) : null}
                <Button className="max-w-full" disabled={!canAdvance} onClick={next} data-testid="onboarding-next">
                  <span className="truncate">
                    {last
                      ? 'Finish'
                      : step.id === 'welcome'
                        ? 'Continue with recommended setup'
                        : choosingFolder && folder
                          ? `Use ${directoryName(folder)}`
                          : 'Next'}
                  </span>
                  <ArrowRight />
                </Button>
              </div>
            </div>
          </div>
        </div>
      </DialogPrimitive.Content>
    </DialogPrimitive.Root>
  );
}

const WELCOME_BOTS: ReadonlyArray<{
  id: string;
  style: BlobStyle;
  seed: string;
  size: number;
  initialColorIndex: number;
  floatDuration: number;
}> = [
  { id: 'bot-1', style: 'crystal', seed: 'welcome-ember-1', size: 66, initialColorIndex: 10, floatDuration: 3.1 },
  { id: 'bot-2', style: 'mosaic', seed: 'welcome-ember-2', size: 70, initialColorIndex: 2, floatDuration: 3.6 },
  { id: 'bot-3', style: 'buddy', seed: 'welcome-ember-3', size: 78, initialColorIndex: 14, floatDuration: 2.9 },
  { id: 'bot-4', style: 'lava', seed: 'welcome-ember-4', size: 70, initialColorIndex: 17, floatDuration: 3.4 },
  { id: 'bot-5', style: 'buddy', seed: 'welcome-ember-5', size: 64, initialColorIndex: 22, floatDuration: 3.8 },
];

function Welcome({
  canContainer,
  localReady,
  onChooseManually,
}: {
  canContainer: boolean;
  localReady: boolean;
  onChooseManually: () => void;
}) {
  const reducedMotion = useReducedMotion();
  const [colors, setColors] = React.useState<Record<string, number>>(() =>
    Object.fromEntries(WELCOME_BOTS.map((bot) => [bot.id, bot.initialColorIndex]))
  );
  const [probe, setProbe] = React.useState<ContainerProbeResult | null>(null);
  const [probing, setProbing] = React.useState(
    () => canContainer && typeof window !== 'undefined' && typeof window.ember?.probeContainerRuntimes === 'function'
  );

  React.useEffect(() => {
    if (!canContainer || typeof window === 'undefined' || typeof window.ember?.probeContainerRuntimes !== 'function') {
      setProbing(false);
      return;
    }
    let live = true;
    setProbing(true);
    void window.ember
      .probeContainerRuntimes()
      .then((result) => {
        if (live) setProbe(result);
      })
      .catch(() => {
        // Leave probe null; card still renders clean fallback guidance.
      })
      .finally(() => {
        if (live) setProbing(false);
      });
    return () => {
      live = false;
    };
  }, [canContainer]);

  const cycleBotColor = (id: string) => {
    setColors((prev) => ({
      ...prev,
      [id]: ((prev[id] ?? 0) + 1) % AVATAR_COLOR_COUNT,
    }));
  };

  const primaryRuntime = React.useMemo(() => {
    if (!probe) return null;
    const preferredId = probe.readyRuntime ?? probe.startableRuntime ?? probe.recommendedRuntime;
    return probe.runtimes.find((entry) => entry.runtime === preferredId) ?? probe.runtimes[0] ?? null;
  }, [probe]);

  const runtimeBadge = (() => {
    if (!canContainer) {
      return localReady
        ? { label: 'Ready', tone: 'ok' as const, title: 'This computer', detail: 'Ember’s built-in engine is running locally and ready.' }
        : { label: 'Checking', tone: 'muted' as const, title: 'This computer', detail: 'Connect to this computer or another machine on your network.' };
    }
    if (probing && !probe) {
      return { label: 'Checking…', tone: 'muted' as const, title: 'Container sandbox', detail: 'Inspecting local container runtimes on this computer.' };
    }
    if (primaryRuntime?.running) {
      return { label: 'Ready', tone: 'ok' as const, title: primaryRuntime.label, detail: 'Ready to create an isolated sandbox container for your bots.' };
    }
    if (primaryRuntime?.installed && primaryRuntime.canStart) {
      return { label: 'Stopped', tone: 'warn' as const, title: primaryRuntime.label, detail: 'Installed — Ember can start it automatically in the next step.' };
    }
    if (primaryRuntime?.canInstall) {
      return { label: 'One-click install', tone: 'accent' as const, title: primaryRuntime.label, detail: 'Ember can download the signed macOS installer for you.' };
    }
    return {
      label: 'Optional',
      tone: 'muted' as const,
      title: primaryRuntime?.label ?? 'Container sandbox',
      detail: 'Install a container runtime anytime, or run bots directly on this computer.',
    };
  })();

  const badgeClass = (tone: 'ok' | 'warn' | 'accent' | 'muted') =>
    cn(
      'shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium',
      tone === 'ok' && 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
      tone === 'warn' && 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
      tone === 'accent' && 'bg-highlight/15 text-highlight',
      tone === 'muted' && 'bg-muted text-muted-foreground'
    );

  return (
    <div className="mx-auto flex min-h-full max-w-xl flex-col items-center justify-center gap-5 py-4 text-center">
      <div className="flex flex-wrap items-end justify-center gap-2 sm:gap-3" data-testid="welcome-bots">
        {WELCOME_BOTS.slice(0, 4).map((bot, position) => {
          const colorIndex = colors[bot.id] ?? bot.initialColorIndex;
          const identity = { ...seedIdentity(bot.seed), colorIndex };
          return (
            <button
              key={bot.id}
              type="button"
              onClick={() => cycleBotColor(bot.id)}
              aria-label={`Change color of bot ${position + 1}`}
              data-color-index={colorIndex}
              title="Click to change color"
              className="cursor-pointer rounded-full p-1.5 outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <motion.span
                className="inline-flex"
                animate={reducedMotion ? undefined : { y: [-4, 2, -4] }}
                transition={
                  reducedMotion
                    ? undefined
                    : { y: { duration: bot.floatDuration, repeat: Infinity, ease: 'easeInOut', delay: position * 0.2 } }
                }
                whileHover={reducedMotion ? undefined : { scale: 1.08, y: -5 }}
                whileTap={reducedMotion ? undefined : { scale: 0.92 }}
              >
                <Blob style={bot.style} seed={bot.seed} identity={identity} size={Math.round(bot.size * 0.72)} mood="thinking" />
              </motion.span>
            </button>
          );
        })}
      </div>

      <div className="flex flex-col items-center gap-1.5">
        <span className={badgeClass('ok')}>Ready in under a minute</span>
        <h3 className="text-2xl font-semibold">Welcome to Ember</h3>
        <p className="max-w-md text-sm leading-relaxed text-muted-foreground">
          {canContainer
            ? 'Here’s what Ember found on this computer — we can set up a safe container automatically.'
            : 'Say hello to your bots. They’re up for a chat, happy to show their work, and never forget a recurring task.'}
        </p>
      </div>

      <div
        data-testid="onboarding-preflight"
        className="w-full divide-y divide-border/70 rounded-xl border border-border/80 bg-card/80 text-left text-xs shadow-xs"
      >
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <p className="font-medium text-foreground">{runtimeBadge.title}</p>
            <p className="mt-0.5 text-[11.5px] text-muted-foreground">{runtimeBadge.detail}</p>
          </div>
          <span className={badgeClass(runtimeBadge.tone)}>{runtimeBadge.label}</span>
        </div>

        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <p className="font-medium text-foreground">Ollama (local models)</p>
            <p className="mt-0.5 text-[11.5px] text-muted-foreground">
              {probe?.availableCredentials.ollama
                ? 'Running locally — Ember bridges it into your container automatically.'
                : 'Optional — run Ollama anytime to use free local models.'}
            </p>
          </div>
          <span className={badgeClass(probe?.availableCredentials.ollama ? 'ok' : 'muted')}>
            {probing && !probe ? 'Checking…' : probe?.availableCredentials.ollama ? 'Detected' : 'Not running'}
          </span>
        </div>

        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <p className="font-medium text-foreground">AI provider logins &amp; keys</p>
            <p className="mt-0.5 text-[11.5px] text-muted-foreground">
              {probe?.availableCredentials.providers
                ? 'Existing credentials found on this computer — ready to copy if you choose.'
                : 'Sign in or add an API key from Anthropic, OpenAI, Gemini, and more.'}
            </p>
          </div>
          <span className={badgeClass(probe?.availableCredentials.providers ? 'accent' : 'muted')}>
            {probing && !probe ? 'Checking…' : probe?.availableCredentials.providers ? 'Found' : 'Set up next'}
          </span>
        </div>
      </div>

      <button
        type="button"
        onClick={onChooseManually}
        className="text-xs text-muted-foreground underline underline-offset-4 transition-colors hover:text-foreground"
      >
        Choose manually (this computer or SSH)
      </button>
    </div>
  );
}

const SETUP_ROLE_EXPLANATIONS: Record<
  OnboardingSetupRole,
  { lead: string; body: string }
> = {
  container: {
    lead: 'Recommended for new users — we’ll set everything up for you.',
    body: 'Bots can modify files, install tools, and run commands. That gives you superpowers, but it also carries some risk if you run them directly on your computer. The solution? Running inside a container puts your bots in an isolated sandbox on this computer so they can work safely without touching the rest of your system. We’ll copy over any existing logins you have on your current computer and you can decide if you want to use them in the container.',
  },
  local: {
    lead: 'Direct access to your computer, with real trade-offs.',
    body: 'Your bots run directly on this computer with your user permissions — they can read, edit, and delete local files or run shell commands outside a sandbox. Ember asks for your approval before sensitive actions unless you turn on YOLO mode. Pick this if you want direct access to local folders and tools and are comfortable with the risk.',
  },
  remote: {
    lead: 'Control bots running on another machine.',
    body: 'Connect this app to an existing workstation, home server, or cloud machine over SSH or with a URL and token. Your files, credentials, and conversation history stay on that machine, and Ember can install Kiln over SSH automatically.',
  },
};

function InstancesOverview() {
  return (
    <div className="flex flex-col gap-5 py-4">
      <div className="space-y-1.5">
        <h3 className="text-2xl font-semibold">What is an instance?</h3>
        <p className="text-sm text-muted-foreground">
          An instance is any place your bots run. Each one keeps its own chats, files, and tools — and you can switch
          between them anytime from <span className="font-medium text-foreground">Instances</span>.
        </p>
      </div>

      <div className="rounded-xl border border-border/80 bg-muted/20 p-4 sm:p-6">
        <svg
          viewBox="0 0 640 240"
          role="img"
          aria-label="Diagram showing three kinds of instances: this computer, an isolated container inside this computer, and another computer on your network."
          className="h-auto w-full text-foreground"
        >
          {/* This computer */}
          <rect
            x="24"
            y="24"
            width="280"
            height="176"
            rx="16"
            className="fill-background stroke-border"
            strokeWidth="2"
          />
          <text x="44" y="54" className="fill-foreground text-[14px] font-semibold">
            This computer
          </text>
          <text x="44" y="73" className="fill-muted-foreground text-[11.5px]">
            Direct local instance
          </text>

          {/* Container nested inside This computer */}
          <rect
            x="44"
            y="92"
            width="240"
            height="88"
            rx="12"
            className="fill-highlight/10 stroke-highlight"
            strokeWidth="2"
            strokeDasharray="6 4"
          />
          <text x="64" y="124" className="fill-foreground text-[13.5px] font-semibold">
            Container
          </text>
          <text x="64" y="144" className="fill-muted-foreground text-[11.5px]">
            Isolated sandbox inside
          </text>
          <text x="64" y="160" className="fill-muted-foreground text-[11.5px]">
            this computer
          </text>

          {/* Computer stand */}
          <line x1="130" y1="200" x2="198" y2="200" className="stroke-border" strokeWidth="4" strokeLinecap="round" />
          <line x1="112" y1="212" x2="216" y2="212" className="stroke-border" strokeWidth="3" strokeLinecap="round" />

          {/* Network link */}
          <line
            x1="312"
            y1="112"
            x2="416"
            y2="112"
            className="stroke-muted-foreground"
            strokeWidth="2"
            strokeDasharray="4 5"
          />
          <circle cx="312" cy="112" r="4" className="fill-muted-foreground" />
          <circle cx="416" cy="112" r="4" className="fill-muted-foreground" />
          <text x="364" y="98" textAnchor="middle" className="fill-muted-foreground text-[11px] font-medium">
            Network
          </text>

          {/* Another computer on the network */}
          <rect
            x="424"
            y="48"
            width="192"
            height="128"
            rx="16"
            className="fill-background stroke-border"
            strokeWidth="2"
          />
          <text x="444" y="84" className="fill-foreground text-[14px] font-semibold">
            Another computer
          </text>
          <text x="444" y="106" className="fill-muted-foreground text-[11.5px]">
            Workstation, server, or
          </text>
          <text x="444" y="122" className="fill-muted-foreground text-[11.5px]">
            Mac on your network
          </text>
          <line x1="490" y1="176" x2="550" y2="176" className="stroke-border" strokeWidth="4" strokeLinecap="round" />
          <line x1="474" y1="188" x2="566" y2="188" className="stroke-border" strokeWidth="3" strokeLinecap="round" />
        </svg>
      </div>

      <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
        <div className="rounded-lg border border-border/70 bg-background/60 p-3">
          <p className="font-semibold text-foreground">This computer</p>
          <p className="mt-1 text-muted-foreground">Bots work directly with folders and tools on your machine.</p>
        </div>
        <div className="rounded-lg border border-highlight/40 bg-highlight/5 p-3">
          <p className="font-semibold text-foreground">Container</p>
          <p className="mt-1 text-muted-foreground">A safe, isolated space inside your computer with its own tools.</p>
        </div>
        <div className="rounded-lg border border-border/70 bg-background/60 p-3">
          <p className="font-semibold text-foreground">Another computer</p>
          <p className="mt-1 text-muted-foreground">Connect to another machine over SSH or your private network.</p>
        </div>
      </div>
    </div>
  );
}

function SetupChoice({
  setupRole,
  canContainer,
  onSelectRole,
}: {
  setupRole: OnboardingSetupRole;
  canContainer: boolean;
  onSelectRole: (role: OnboardingSetupRole) => void;
}) {
  const reducedMotion = useReducedMotion();
  const roles: Array<{
    id: OnboardingSetupRole;
    badge: { label: string; tone: 'safe' | 'risk' | 'neutral' };
    title: string;
  }> = [
    ...(canContainer
      ? [
          {
            id: 'container' as const,
            title: 'Work in a container on this computer.',
            badge: { label: 'Safe', tone: 'safe' as const },
          },
        ]
      : []),
    {
      id: 'local',
      title: 'Work directly on this computer.',
      badge: { label: 'Some Risk', tone: 'risk' },
    },
    {
      id: 'remote',
      title: 'Connect to Ember on another computer.',
      badge: { label: 'Advanced', tone: 'neutral' },
    },
  ];

  const explanation = SETUP_ROLE_EXPLANATIONS[setupRole];
  const words = React.useMemo(() => explanation.body.split(' '), [explanation.body]);
  const lastRoleRef = React.useRef<OnboardingSetupRole>(setupRole);
  const [visibleWords, setVisibleWords] = React.useState<number>(words.length);

  React.useEffect(() => {
    if (reducedMotion || lastRoleRef.current === setupRole) {
      lastRoleRef.current = setupRole;
      setVisibleWords(words.length);
      return;
    }
    lastRoleRef.current = setupRole;
    setVisibleWords(0);
    let count = 0;
    const timer = window.setInterval(() => {
      count += 2;
      if (count >= words.length) {
        setVisibleWords(words.length);
        window.clearInterval(timer);
      } else {
        setVisibleWords(count);
      }
    }, 24);
    return () => window.clearInterval(timer);
  }, [setupRole, words, reducedMotion]);

  const streaming = !reducedMotion && visibleWords < words.length;

  return (
    <div className="flex flex-col gap-5 py-4">
      <h3 className="text-2xl font-semibold">How do you want to set up Ember?</h3>
      <div
        className={cn(
          'grid grid-cols-1 gap-3',
          canContainer ? 'sm:grid-cols-3' : 'sm:grid-cols-2'
        )}
        role="radiogroup"
        aria-label="How do you want to set up Ember?"
      >
        {roles.map((role) => {
          const active = setupRole === role.id;
          return (
            <label
              key={role.id}
              className={cn(
                'flex w-full cursor-pointer items-start gap-3 rounded-lg border p-4 text-left transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring',
                active
                  ? 'border-highlight bg-highlight text-highlight-foreground'
                  : 'border-border/80 bg-background/60 hover:border-border hover:bg-muted/30'
              )}
            >
              <input
                type="radio"
                name="computer-role"
                className="mt-1 flex-none"
                checked={active}
                onChange={() => onSelectRole(role.id)}
              />
              <span className="flex min-w-0 flex-1 flex-col items-start gap-2">
                <span className={cn('block font-semibold leading-snug', active ? 'text-highlight-foreground' : 'text-foreground')}>
                  {role.title}
                </span>
                <span
                  className={cn(
                    'inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold leading-tight',
                    role.badge.tone === 'safe'
                      ? active
                        ? 'border-transparent bg-card text-emerald-700 dark:text-emerald-300'
                        : 'border-emerald-500/35 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                      : role.badge.tone === 'risk'
                        ? active
                          ? 'border-transparent bg-card text-amber-800 dark:text-amber-300'
                          : 'border-amber-500/35 bg-amber-500/15 text-amber-800 dark:text-amber-300'
                        : active
                          ? 'border-transparent bg-card text-foreground'
                          : 'border-border/80 bg-muted/70 text-muted-foreground'
                  )}
                >
                  {role.badge.label}
                </span>
              </span>
            </label>
          );
        })}
      </div>

      <div
        data-testid="setup-role-explanation"
        aria-live="polite"
        className="flex items-start gap-3.5 rounded-xl border border-border/70 bg-card/80 p-4"
      >
        <div className="mt-0.5 flex-none" aria-hidden="true">
          <Blob
            style="buddy"
            seed="setup-guide-bot"
            identity={{ ...seedIdentity('setup-guide-bot'), colorIndex: 12 }}
            size={40}
            mood={streaming ? 'thinking' : 'idle'}
            interactive={false}
          />
        </div>
        <div className="min-h-[4.75rem] min-w-0 flex-1">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={setupRole}
              initial={reducedMotion ? false : { opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reducedMotion ? undefined : { opacity: 0, y: -3 }}
              transition={{ duration: reducedMotion ? 0 : 0.16, ease: 'easeOut' }}
              className="flex flex-col gap-1"
            >
              <p className="text-sm font-semibold text-foreground">{explanation.lead}</p>
              <p className="text-sm leading-relaxed text-muted-foreground">
                {words.slice(0, visibleWords).join(' ')}
              </p>
            </motion.div>
          </AnimatePresence>
        </div>
      </div>
    </div>
  );
}

function LocalRecovery({
  problem,
  retrying,
  onRetry,
  onConnect,
}: {
  problem: string | null;
  retrying: boolean;
  onRetry: () => void;
  onConnect: () => void;
}) {
  return (
    <div className="flex max-w-xl flex-col gap-4">
      <h3 className="text-2xl font-semibold">Local engine is not ready yet</h3>
      <p className="leading-relaxed text-muted-foreground">
        {problem ?? 'Ember’s local engine isn’t answering yet. Choose Retry below, or connect to another computer.'}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={onRetry} disabled={retrying}>
          {retrying ? <Loader2 className="animate-spin" /> : null}
          Retry
        </Button>
        <Button variant="secondary" onClick={onConnect}>Connect to another computer</Button>
      </div>
    </div>
  );
}

const LazyEndpointsSettings = React.lazy(() => import('./EndpointsSettings'));
const LazyContainerEndpointSetup = React.lazy(() => import('./ContainerEndpointSetup'));

function ContainerAndLocalHosts({
  sandboxName,
  localName,
  onSandboxNameChange,
  onLocalNameChange,
  sandboxReady,
  localReady,
  localProblem,
  retryingLocal,
  onRetryLocal,
}: {
  sandboxName: string;
  localName: string;
  onSandboxNameChange: (value: string) => void;
  onLocalNameChange: (value: string) => void;
  sandboxReady: boolean;
  localReady: boolean;
  localProblem: string | null;
  retryingLocal: boolean;
  onRetryLocal: () => void;
}) {
  return (
    <div className="flex max-w-2xl flex-col gap-5 py-2" data-testid="onboarding-hosts-step">
      <div className="flex flex-col gap-1.5">
        <h3 className="text-2xl font-semibold">You now have two places to run bots</h3>
        <p className="text-base leading-relaxed text-muted-foreground">
          Ember is set up both inside your container sandbox and directly on this computer. You can switch between them anytime in the sidebar — customize their names below if you like.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-3 rounded-xl border border-border bg-muted/30 p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
              Container · Extra Safe
            </span>
            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
              {sandboxReady ? (
                <>
                  <CheckCircle2 className="size-3.5 text-success" aria-hidden="true" />
                  Running
                </>
              ) : (
                <>
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  Starting…
                </>
              )}
            </span>
          </div>
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">Container name</span>
            <input
              type="text"
              value={sandboxName}
              onChange={(event) => onSandboxNameChange(event.target.value)}
              placeholder="Sandbox"
              aria-label="Container name"
              maxLength={60}
              className="rounded-md border bg-background px-3 py-2 text-sm font-medium text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            />
          </label>
          <p className="text-sm leading-relaxed text-muted-foreground">
            Runs bots inside an isolated Linux container with{' '}
            <span className="inline-flex items-center rounded-md border border-warning/60 bg-warning/10 px-1.5 py-0.5 align-baseline text-xs text-warning">
              <YoloLabel />
            </span>{' '}
            mode turned on by default. Best for everyday tasks, coding, and running commands safely without touching the rest of your computer.
          </p>
        </div>

        <div className="flex flex-col gap-3 rounded-xl border border-border bg-muted/30 p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
              Local · Direct access
            </span>
            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
              {localReady ? (
                <>
                  <CheckCircle2 className="size-3.5 text-success" aria-hidden="true" />
                  Running
                </>
              ) : localProblem ? (
                <button
                  type="button"
                  onClick={onRetryLocal}
                  disabled={retryingLocal}
                  className="text-xs font-medium text-foreground underline underline-offset-2"
                >
                  {retryingLocal ? 'Starting…' : 'Retry local'}
                </button>
              ) : (
                <>
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  Starting…
                </>
              )}
            </span>
          </div>
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">Local computer name</span>
            <input
              type="text"
              value={localName}
              onChange={(event) => onLocalNameChange(event.target.value)}
              placeholder="This computer"
              aria-label="Local computer name"
              maxLength={60}
              className="rounded-md border bg-background px-3 py-2 text-sm font-medium text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            />
          </label>
          <p className="text-sm leading-relaxed text-muted-foreground">
            Runs directly on your computer with normal permission prompts. Use this when a bot needs direct access to local folders, native apps, or tools installed on your machine.
          </p>
        </div>
      </div>
    </div>
  );
}

function ContainerConnection({
  selected,
  host,
  notice,
  endpoints,
  instances,
  onSelect,
}: {
  selected: PiEndpoint | null;
  host?: Instance;
  notice: string;
  endpoints: PiEndpoint[];
  instances: Instance[];
  onSelect: (endpoint: PiEndpoint | null, message: string) => void;
}) {
  const [startingError, setStartingError] = React.useState('');
  const [starting, setStarting] = React.useState(false);
  const existingContainers = endpoints.filter((endpoint) => Boolean(endpoint.container));

  const startSelectedContainer = async (endpoint: PiEndpoint) => {
    if (!window.ember?.containerKilnAction) return;
    setStarting(true);
    setStartingError('');
    try {
      const res = await window.ember.containerKilnAction(endpoint.id, 'start');
      if (!res.ok) setStartingError(res.message);
    } catch {
      setStartingError(`Ember couldn’t start ${endpoint.label}. Check your container runtime and try again.`);
    } finally {
      setStarting(false);
    }
  };

  if (selected) {
    const ready = Boolean(host && host.status === 'ready');
    return (
      <div className="flex max-w-xl flex-col items-start gap-4 [overflow-wrap:anywhere]">
        <h3 className="text-2xl font-semibold">
          {ready ? `${selected.label} is ready` : `Starting ${selected.label}…`}
        </h3>
        <p role="status" className="leading-relaxed text-muted-foreground">
          {ready
            ? notice || 'Your container is running. Select Next to choose an AI provider for your bots.'
            : `Waiting for ${selected.label} to finish starting…`}
        </p>
        {ready ? (
          <p className="text-sm leading-relaxed text-muted-foreground">
            <span className="inline-flex items-center rounded-md border border-warning/60 bg-warning/10 px-1.5 py-0.5 align-baseline text-xs text-warning">
              <YoloLabel />
            </span>{' '}
            mode is turned on by default inside your container sandbox so bots can work without asking for every step. You can change this anytime in Settings.
          </p>
        ) : null}
        {!ready ? (
          <div className="flex flex-col items-start gap-3">
            {startingError ? (
              <p role="alert" className="text-sm text-destructive">{startingError}</p>
            ) : (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                <span>Connecting to container…</span>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              {startingError && window.ember?.containerKilnAction ? (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={starting}
                  onClick={() => void startSelectedContainer(selected)}
                >
                  {starting ? 'Starting…' : `Start ${selected.label}`}
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={starting}
                onClick={() => {
                  setStartingError('');
                  onSelect(null, '');
                }}
              >
                Choose another container
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex max-w-xl flex-col gap-5 py-2">
      <div className="flex flex-col gap-2">
        <h3 className="text-2xl font-semibold">Set up a container</h3>
        <p className="text-base leading-relaxed text-muted-foreground">
          Bots can do things like modify and update files. This gives you superpowers — but it also has some risk. To make it safe, we run the bots inside a sandbox called a container. Click Start below to start your container.
        </p>
      </div>
      {existingContainers.length > 0 ? (
        <div className="flex flex-col gap-2 rounded-lg border border-border/70 bg-muted/20 p-3">
          <p className="text-xs font-medium text-foreground">Or use an existing container on this computer</p>
          <div className="flex flex-wrap gap-2">
            {existingContainers.map((endpoint) => {
              const status = instances.find((instance) => instance.id === endpoint.id)?.status;
              return (
                <Button
                  key={endpoint.id}
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setStartingError('');
                    onSelect(endpoint, `${endpoint.label} is selected.`);
                    if (status !== 'ready') void startSelectedContainer(endpoint);
                  }}
                >
                  {endpoint.label}
                  {status === 'ready' ? ' (Running)' : ''}
                </Button>
              );
            })}
          </div>
        </div>
      ) : null}
      <React.Suspense fallback={<span className="text-muted-foreground">Checking your computer…</span>}>
        <LazyContainerEndpointSetup
          simple
          existingLabels={endpoints.map((endpoint) => endpoint.label)}
          onCreated={(endpoint, message) => onSelect(endpoint, message)}
        />
      </React.Suspense>
    </div>
  );
}

function RemoteConnection({
  selected, host, loaded, onSelect, endpoints, instances, onChange, onRefresh,
}: Pick<Props, 'endpoints' | 'instances' | 'onChange'> & {
  selected?: PiEndpoint;
  host?: Instance;
  loaded: boolean;
  onSelect: (id?: string) => void;
  onRefresh: Props['onRefreshInstances'];
}) {
  if (selected) {
    const status = instances.find(instance => instance.id === selected.id)?.status;
    const offline = status === 'unreachable' || status === 'unsupported';
    return (
      <div className="flex max-w-xl flex-col items-start gap-4 [overflow-wrap:anywhere]">
        <h3 className="text-2xl font-semibold">
          {loaded ? `Connected to ${selected.label}` : `Connecting to ${selected.label}`}
        </h3>
        <p role="status" className="leading-relaxed text-muted-foreground">
          {loaded ? 'Your bots, files and models stay there. Keep that computer or container running while you use Ember here.'
            : offline ? `${selected.label} isn’t answering. Check that Kiln is running, then retry or change the connection.`
            : host ? `Ember is loading your bots from ${selected.label}.` : `Ember is checking the connection to ${selected.label}.`}
        </p>
        <div className="flex flex-wrap gap-2">
          {!loaded ? <Button onClick={() => onRefresh(host?.id)}>Retry</Button> : null}
          <Button variant="secondary" onClick={() => onSelect()}>Change connection</Button>
        </div>
      </div>
    );
  }
  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <h3 className="text-2xl font-semibold">Connect to Ember</h3>
      <p className="leading-relaxed text-muted-foreground">
        Connect <strong>over SSH</strong> to find or install Kiln on another computer automatically, or enter a{' '}
        <strong>URL and token</strong> from <strong>Settings → Remote access → Share this Kiln</strong> (or a container).
      </p>
      <React.Suspense fallback={<span className="text-muted-foreground">Loading connection options…</span>}>
        <LazyEndpointsSettings onSelectRemote={onSelect} endpoints={endpoints} instances={instances}
          onChange={onChange} onRefreshInstances={onRefresh} />
      </React.Suspense>
    </div>
  );
}

function Providers({
  state,
  endpoints,
  instances,
  isContainer,
  onConnected,
  instanceDefaults,
  onRefreshInstances,
  onRefreshModels,
  onProviderCatalog,
  initialTestStates,
  onTestStatesChange,
  onValidationChange,
  providersReady,
  providerValidationReady,
  hasExternalProvider,
}: {
  state: OnboardingState;
  endpoints: PiEndpoint[];
  instanceDefaults: Record<string, InstanceDefaults>;
  instances: Instance[];
  isContainer?: boolean;
  onConnected: () => void;
  onRefreshInstances: () => void;
  onRefreshModels: (instanceId: string, options?: { upstream?: boolean; providers?: readonly string[] }) => void;
  onProviderCatalog: (id: string, providers: PiProviderInfo[]) => void;
  initialTestStates?: Record<string, ProviderTestState>;
  onTestStatesChange: (id: string, states: Record<string, ProviderTestState>) => void;
  onValidationChange: (id: string, summary: ProviderValidationSummary) => void;
  providersReady: boolean;
  providerValidationReady: boolean;
  hasExternalProvider: boolean;
}) {
  const discoveredPlace = isContainer ? 'in your container' : 'on this computer';
  return (
    <div className="flex flex-col gap-4">
      <div>
        <h3 className="text-xl font-semibold">Choose an AI provider</h3>
        <p className="mt-1 text-base text-muted-foreground">
          {providersReady
            ? providerValidationReady
              ? `These providers were discovered ${discoveredPlace}.`
              : `These providers were discovered ${discoveredPlace}. Test at least one to verify it works before continuing.`
            : 'Sign in or paste an API key for a provider below, then select Next to choose a default model.'}
        </p>
        {!providersReady ? <details className="my-3 rounded-lg bg-muted/40 px-3 py-2 text-muted-foreground">
            <summary className="cursor-pointer font-medium text-highlight">No token provider yet? Free tokens are available.</summary>
            <p className="my-2">{FREE_MODEL_TIP}</p>
            <button type="button" className="mr-4 underline" onClick={() => void window.ember.openExternal('https://openrouter.ai/settings/keys')}>Open OpenRouter</button>
            <button type="button" className="underline" onClick={() => void window.ember.openExternal('https://opencode.ai/zen')}>Open OpenCode</button>
        </details> : null}
      </div>
      <ProvidersSettings
        onboarding
        hasExternalProvider={hasExternalProvider}
        onConnected={onConnected}
        onProviderCatalog={onProviderCatalog}
        initialTestStates={initialTestStates}
        onTestStatesChange={onTestStatesChange}
        onValidationChange={onValidationChange}
        endpoints={endpoints.filter(endpoint => endpoint.id === state.targetInstanceId)}
        instances={instances}
        onProviderChange={(id, options) => { onRefreshInstances(); onRefreshModels(id, options); }}
        instanceDefaults={instanceDefaults}
        {...(state.targetInstanceId ? { initialEndpointId: state.targetInstanceId } : {})}
      />
      <p className="text-base text-muted-foreground">
        You can change all of this later in Settings → Providers (it saves as you go).
      </p>
    </div>
  );
}

function FirstAgent({ state, instances, projectUsageByInstance, instanceDefaults, folder, checked, onChoose, onGoToConnection, project, setProject }: {
  state: OnboardingState;
  instances: Instance[];
  projectUsageByInstance?: Record<string, ProjectUsage[]>;
  instanceDefaults: Record<string, InstanceDefaults>;
  folder?: string;
  checked: boolean;
  onChoose: (directory: string) => void;
  onGoToConnection: () => void;
  project: string;
  setProject: (directory: string) => void;
}) {
  const target = instances.find((instance) => instance.id === state.targetInstanceId);
  const workspace = target ? instanceDefaults[target.id]?.workspaceDirectory : undefined;
  if (!target) {
    return (
      <div className="flex max-w-xl flex-col items-start gap-3 text-muted-foreground" data-testid="onboarding-first-bot-disconnected">
        <h3 className="text-base font-semibold text-foreground">Connect a Kiln first</h3>
        <p className="leading-relaxed">
          Kiln isn’t connected yet, so Ember can’t browse folders or start a bot here. Retry the included Kiln on this computer or connect another host in Where to run Kiln.
        </p>
        <Button variant="secondary" onClick={onGoToConnection}>Where to run Kiln</Button>
      </div>
    );
  }
  return (
    <div className="flex max-w-xl flex-col gap-5">
      <h3 className="text-base font-semibold">Where does your work live?</h3>
      <p className="leading-relaxed text-muted-foreground">
        Choose your workspace — the folder where you already keep your projects or work.
        You can pick a project inside it for each new chat. You can always access folders elsewhere if you wish,
        as well.
      </p>
      <div className="rounded-lg border bg-background/60 p-4">
        <p className="mb-2 text-sm text-muted-foreground">Workspace on {target.label}</p>
        <ProjectPicker key={target.id} instance={target} projects={[]} projectUsage={projectUsageByInstance?.[target.id]} workspaceOnly value={folder ?? ''} workspace={folder}
          onWorkspaceChange={onChoose} onSelect={() => {}} />
        {folder ? <p className="mt-2 break-all text-sm text-muted-foreground">{folder}</p> :
          checked && workspace ? <p role="status">{target.label} could not open {workspace}. Choose another workspace above.</p> : null}
      </div>
      {folder ? <details open={project ? true : undefined}>
        <summary className="mb-2 cursor-pointer text-sm text-muted-foreground">Start in a different project (optional)</summary>
        <ProjectPicker key={`${target.id}:${folder}`} instance={target} projects={[]} projectUsage={projectUsageByInstance?.[target.id]} value={project || folder} workspace={folder}
          onWorkspaceChange={onChoose} onSelect={setProject} />
      </details> : null}
    </div>
  );
}
