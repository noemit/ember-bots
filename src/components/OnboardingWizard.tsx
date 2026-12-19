import type { ProjectUsage } from '../lib/projectUsage';
import * as React from 'react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { ArrowRight, Check, CircleAlert, FolderOpen, KeyRound, Loader2, PlugZap, RefreshCw, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import OnboardingPrivacy from './OnboardingPrivacy';
import OnboardingUpdates from './OnboardingUpdates';
import { useDesktopUpdateSnapshot } from '../hooks/useDesktopUpdateSnapshot';
import Blob from '../blob/Blob';
import { blobColor } from '../blob/color';
import { piLoadDirectories, type PiProviderInfo } from '../piApi';
import type { ModelList } from '../api';
import LocalTokenSettings from './LocalTokenSettings';
import ProvidersSettings from './ProvidersSettings';
import ProjectPicker, { directoryName } from './ProjectPicker';
import { withInstanceDefaultModel } from '@/lib/instanceDefaultModel';
import { cn } from '@/lib/utils';
import { groupOnboardingModels } from '@/lib/onboardingModels';
import {
  canDismissOnboarding,
  canFinish,
  onboardingModelReady,
  FREE_MODEL_TIP,
  isCompactStep,
  stepStates,
  stepsFor,
  type OnboardingSetupRole,
  type OnboardingState,
  type OnboardingStep,
  type OnboardingStepId,
} from '@/lib/onboarding';
import { modelRefKey } from '../types';
import type { EmberSettings, EmberSettingsPatch, InstanceDefaults, Instance, LocalHarnessToken, PiEndpoint } from '../types';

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
  onDismiss: () => void;
  onRetryLocal: () => Promise<void>;
  onRefreshInstances: () => void;
  onChange: (patch: EmberSettingsPatch) => void | Promise<unknown>;
  onStartAgent: (input: { instanceId: string; directory: string | null }) => void;
  loadToken?: (options?: { rotate?: boolean }) => Promise<LocalHarnessToken>;
  initialStepOverride?: OnboardingStepId;
};

const stepIcon = (id: OnboardingStepId) => {
  switch (id) {
    case 'welcome':
      return Sparkles;
    case 'connection':
      return PlugZap;
    case 'token':
      return KeyRound;
    case 'providers':
      return KeyRound;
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
 * Existing installs can dismiss from every step. Fresh setup requires a model and a confirmed
 * workspace on the same computer, including when leaving through Escape.
 *
 * Adaptive by design — see `lib/onboarding.ts` for the decisions. A person connected to one
 * computer never sees the container instructions, and the token step shrinks to a line.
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
  loadToken,
  initialStepOverride,
}: Props) {
  const { supportsChecks } = useDesktopUpdateSnapshot();
  const [selectedComputer, setSelectedComputer] = React.useState<string>();
  const target = selectedComputer && endpoints.some(endpoint => endpoint.id === selectedComputer)
    ? selectedComputer : initialState.targetInstanceId;
  const state = { ...initialState, targetInstanceId: target };
  const models = React.useMemo(() => modelsByInstance[target ?? '']?.models ?? [], [modelsByInstance, target]);
  const [setupRole, setSetupRole] = React.useState<OnboardingSetupRole>('primary');
  const steps = stepsFor(state, supportsChecks, setupRole);
  const initialStep: OnboardingStepId = initialStepOverride ?? (startAtWelcome ? 'welcome' : target ? 'providers' : 'connection');
  const [active, setActive] = React.useState<OnboardingStepId>(initialStep);
  const [retrying, setRetrying] = React.useState(false);
  const returnFocus = React.useRef<HTMLElement | null>(null);
  const activeStepButton = React.useRef<HTMLButtonElement | null>(null);
  const marks = stepStates(state, localProblem);
  const [projectChoice, setProjectChoice] = React.useState<{ instanceId: string | null; directory: string }>({ instanceId: null, directory: '' });
  const project = projectChoice.instanceId === target ? projectChoice.directory : '';
  const setProject = (directory: string) => setProjectChoice({ instanceId: target, directory });
  const defaultModel = target ? instanceDefaults[target]?.model : undefined;
  const [providerCatalog, setProviderCatalog] = React.useState<{ id: string; providers: PiProviderInfo[] } | null>(null);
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
  const providersReady = Boolean(target && targetInstance?.status === 'ready' && (
    (providerCatalog?.id === target && providerCatalog.providers.some((provider) => provider.credential || provider.envVar || provider.custom)) ||
    models.some((model) => model.providerID === 'ollama' || model.providerID === 'lmstudio') ||
    targetInstance?.kind !== 'pi'
  ));
  const modelReady = providersReady && onboardingModelReady(defaultModel, visibleModels);
  const workspace = target ? instanceDefaults[target]?.workspaceDirectory : undefined;
  const [location, setLocation] = React.useState<{ id: string; saved?: string; folder?: string }>();
  const checked = location && location.id === target && location.saved === workspace ? location : undefined;
  const folder = checked?.folder;
  const workspaceReady = Boolean(folder && workspace === folder);
  const canDismiss = canDismissOnboarding(startAtWelcome, modelReady, workspaceReady);
  const [saving, setSaving] = React.useState(false);
  const [saveFailed, setSaveFailed] = React.useState(false);
  const [catalogOpen, setCatalogOpen] = React.useState(false);
  const [editingModel, setEditingModel] = React.useState(false);
  const modelSelect = React.useRef<HTMLSelectElement>(null);
  const showModel = providersReady && (!modelReady || editingModel);
  React.useEffect(() => {
    if (active === 'providers' && showModel) {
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
  if (updateCheckConsent === 'allowed' || updateCheckConsent === 'declined') marks.updates = { kind: 'done' };
  if (modelReady) marks.providers = { kind: 'done' };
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

  const index = Math.max(0, steps.findIndex((step) => step.id === active));
  const step = steps[index] ?? steps[0];
  const last = index === steps.length - 1;
  const allowed = (id: OnboardingStepId) => {
    if (id === 'welcome' || id === 'connection' || id === 'token') return true;
    if (id === 'providers') return canFinish(state);
    if (id === 'first-agent') return modelReady;
    return modelReady && workspaceReady;
  };
  const choosingFolder = step.id === 'first-agent';
  const following = steps[index + 1];
  const canAdvance = !saving && (choosingFolder ? modelReady && !!folder :
    following ? allowed(following.id) : modelReady && workspaceReady);
  const next = async () => {
    if (!canAdvance) return;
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
    else if (target && workspace && modelReady && workspaceReady) onStartAgent({ instanceId: target, directory: project || workspace });
  };

  const retry = async () => {
    setRetrying(true);
    try { await onRetryLocal(); } finally { setRetrying(false); }
  };

  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && canDismiss) onDismiss();
      }}
    >
      <DialogPrimitive.Content
        aria-modal="true"
        aria-labelledby="onboarding-title"
        data-testid="onboarding"
        onEscapeKeyDown={(event) => {
          if (!canDismiss) event.preventDefault();
        }}
        onInteractOutside={(event) => event.preventDefault()}
        onOpenAutoFocus={() => {
          if (typeof document !== 'undefined') {
            returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          }
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (typeof document !== 'undefined' && document.activeElement && document.activeElement !== document.body) {
            return;
          }
          const previous = returnFocus.current;
          if (previous?.isConnected && previous !== document.body) previous.focus();
        }}
        className="fixed inset-0 z-50 isolate overflow-hidden bg-background text-base outline-none [&_button]:text-base"
      >
        <DialogPrimitive.Description asChild>
          <span className="sr-only">Set up Kiln, AI providers, and your workspace in Ember Bots.</span>
        </DialogPrimitive.Description>
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 overflow-hidden"
          style={{ backgroundImage: `radial-gradient(ellipse at 100% 0%, color-mix(in oklab, ${blobColor('lava', 'onboarding-fireglow')} 10%, transparent), transparent 55%), radial-gradient(ellipse at 0% 100%, color-mix(in oklab, ${blobColor('crystal', 'onboarding-crystalglow')} 10%, transparent), transparent 50%)` }}>
          <div
            data-testid="onboarding-lava-glow"
            className="absolute -right-24 -top-24 size-[400px] rotate-12 rounded-full opacity-15"
            style={{
              backgroundImage: `radial-gradient(circle at 46% 52%, color-mix(in oklab, ${blobColor('lava', 'onboarding-fireglow')} 65%, #fbbf24), color-mix(in oklab, ${blobColor('lava', 'onboarding-fireglow')} 80%, #ea580c) 38%, transparent 70%)`,
            }}
          />
          <div className="absolute -bottom-24 -left-20 -rotate-12 opacity-10 blur-[40px]">
            <Blob style="crystal" seed="onboarding-crystalglow" size={340} mood="idle" interactive={false} />
          </div>
        </div>
        <div data-testid="onboarding-surface" className="flex h-full w-full flex-col">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border/60 bg-background/65 px-4 py-3.5 backdrop-blur-xl md:flex-nowrap md:gap-4 md:px-6 md:py-[26px]">
            <DialogPrimitive.Title id="onboarding-title" className="text-base font-semibold">
              Setting up Ember Bots
            </DialogPrimitive.Title>
            <div className="flex items-center gap-2">
              <span className="text-base text-muted-foreground">
                Step {index + 1} of {steps.length}
              </span>
              <Button size="sm" variant="ghost" onClick={onDismiss} disabled={!canDismiss || saving} title={!canDismiss ? "Choose a model and workspace before finishing setup" : undefined}>
                Skip for now
              </Button>
            </div>
          </div>

          <div className="flex min-h-0 flex-1 flex-col md:flex-row">
            {/* The plan, not tabs: a tick means done, a dot means not yet, and a warning is the one
                step whose failure changes what the rest of the list means. */}
            <ol
              className="flex w-full flex-none flex-row gap-1.5 overflow-x-auto border-b border-border/60 bg-background/45 px-3 py-2 backdrop-blur-xl md:w-[240px] md:flex-col md:gap-0.5 md:overflow-y-auto md:overflow-x-hidden md:border-r md:border-b-0 md:p-3 lg:w-[260px]"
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
                      disabled={saving || (startAtWelcome && !allowed(entry.id))}
                      onClick={() => setActive(entry.id)}
                      aria-current={current ? 'step' : undefined}
                      className={cn(
                        'flex items-center gap-2 whitespace-nowrap rounded-full px-3 py-1.5 text-left transition-colors disabled:opacity-55 md:w-full md:items-start md:whitespace-normal md:rounded-md md:px-2',
                        current ? 'bg-background shadow-sm ring-1 ring-border/60 md:ring-0' : 'hover:bg-background/60'
                      )}
                    >
                      <span className="flex-none md:mt-0.5">
                        {mark.kind === 'done' ? (
                          <Check className="size-3.5 text-success" />
                        ) : mark.kind === 'failed' ? (
                          <CircleAlert className="size-3.5 text-destructive" />
                        ) : (
                          <Icon className={cn('size-3.5', current ? 'text-foreground' : 'text-muted-foreground')} />
                        )}
                      </span>
                      <span className="flex min-w-0 flex-col">
                        <span className={cn('text-base', current ? 'font-medium text-foreground' : 'text-muted-foreground')}>
                          {position + 1}. {entry.title}
                        </span>
                        <span className="hidden text-base leading-snug text-muted-foreground md:block">{entry.summary}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>

            <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background/50">
              <div key={step.id} className="min-h-0 flex-1 overflow-y-auto px-4 py-5 md:px-8 md:py-7">
                {step.id === 'welcome' ? (
                  <Welcome
                    setupRole={setupRole}
                    onSelectRole={(role) => setSetupRole(role)}
                  />
                ) : null}

                {step.id === 'connection' ? (
                  <Connection
                    state={state}
                    problem={localProblem}
                    retrying={retrying}
                    onRetry={retry}
                    endpoints={endpoints}
                    instances={instances}
                    onChange={onChange}
                    onAdded={onRefreshInstances}
                  />
                ) : null}

                {step.id === 'token' ? (
                  <Token state={state} compact={isCompactStep('token', state)} loadToken={loadToken} onRefreshInstances={onRefreshInstances} />
                ) : null}

                {step.id === 'providers' && endpoints.length > 1 ? (
                  <label className="mb-5 flex flex-wrap items-center gap-3">
                    Computer
                    <select className="min-w-0 rounded-md border bg-background px-3 py-2" value={target ?? ''} onChange={event => {
                      const id = event.target.value;
                      setSelectedComputer(id);
                      setCatalogOpen(false);
                      setEditingModel(false);
                      setProviderCatalog(null);
                      setProject('');
                      onRefreshModels(id);
                    }}>
                      {!target ? <option value="" disabled>Choose a computer</option> : null}
                      {endpoints.map(endpoint => {
                        const ready = instances.some(i => i.id === endpoint.id && i.status === 'ready');
                        return <option key={endpoint.id} value={endpoint.id} disabled={!ready}>{endpoint.label}{ready ? '' : ' (offline)'}</option>;
                      })}
                    </select>
                  </label>
                ) : null}
                {step.id === 'providers' && modelReady && !editingModel ? (
                  <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border bg-card p-4">
                    <Check className="size-5 text-success" />
                    <div className="mr-auto min-w-0">
                      <p className="text-sm text-muted-foreground">{groupedModels.find(group => group.providerId === defaultModel?.providerID)?.label}</p>
                      <strong>{visibleModels.find(m => modelRefKey(m) === modelRefKey(defaultModel!))?.label}</strong>
                    </div>
                    <Button variant="secondary" onClick={() => setEditingModel(true)}>Change model</Button>
                  </div>
                ) : null}
                {step.id === 'providers' && showModel ? (
                  <div className="mb-6 flex flex-col gap-3 rounded-xl border border-border/80 bg-card/60 p-4 shadow-xs">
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
                    <select
                      ref={modelSelect}
                      id="onboarding-default-model"
                      className="h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 text-base shadow-xs transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                      value={defaultModel ? modelRefKey(defaultModel) : ''}
                      onChange={(event) => {
                        const model = models.find((entry) => modelRefKey(entry) === event.target.value);
                        if (!target || !model) return;
                        setEditingModel(false);
                        setCatalogOpen(false);
                        onChange({ instanceDefaults: { ...instanceDefaults, [target]: withInstanceDefaultModel(instanceDefaults[target], model) } });
                      }}
                    >
                      <option value="" disabled>Choose a default model</option>
                      {defaultModel && !modelReady ? <option value={modelRefKey(defaultModel)} disabled>{modelRefKey(defaultModel)} (unavailable)</option> : null}
                      {groupedModels.map((group) => (
                        <optgroup key={group.providerId} label={group.label}>
                          {group.models.map((model) => (
                            <option key={modelRefKey(model)} value={modelRefKey(model)}>
                              {model.label}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                    {!modelReady ? <p className="text-base text-muted-foreground">Choose an available model, then select Continue. If a model is missing, refresh models or connect another provider below.</p> : null}
                  </div>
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
                    <Providers instanceDefaults={instanceDefaults} state={state} endpoints={endpoints} instances={instances} onRefreshInstances={onRefreshInstances} onRefreshModels={onRefreshModels} onProviderCatalog={(id, providers) => setProviderCatalog({ id, providers })} providersReady={providersReady}
                      collapsed={modelReady && !catalogOpen} onExpand={() => setCatalogOpen(true)}
                      onConnected={() => setEditingModel(true)} />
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
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setActive(steps[Math.max(0, index - 1)]?.id ?? 'welcome')}
                  disabled={index === 0 || saving}
                >
                  Back
                </Button>
                <div className="flex-1" />
                {saveFailed && choosingFolder ? <span role="alert">Ember could not save this workspace. Try again or choose another folder.</span> : null}
                {!canAdvance && !saving && step.id !== 'connection' ? <span className="text-sm text-muted-foreground">
                  {!target ? 'Connect a computer first' : !providersReady ? 'Connect a provider first' : !modelReady ? 'Choose a default model to continue' : 'Choose a workspace to continue'}
                </span> : null}
                <Button size="sm" className="max-w-full" disabled={!canAdvance} onClick={next} data-testid="onboarding-next">
                  <span className="truncate">{last ? 'Finish' : choosingFolder && folder ? `Use ${directoryName(folder)}` : step.id === 'providers' ? 'Continue' : 'Next'}</span>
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

function Welcome({
  setupRole,
  onSelectRole,
}: {
  setupRole: OnboardingSetupRole;
  onSelectRole: (role: OnboardingSetupRole) => void;
}) {
  const roles: Array<{ id: OnboardingSetupRole; title: string; detail: string }> = [
    {
      id: 'primary',
      title: 'Primary computer',
      detail: 'Start chats and manage your bots here.',
    },
    {
      id: 'secondary',
      title: 'Secondary computer',
      detail: 'Let your primary computer run bots here.',
    },
  ];
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:gap-4">
        <div className="flex-none p-1">
          <Blob style="buddy" seed="onboarding" size={56} mood="thinking" />
        </div>
        <div className="flex flex-col gap-1">
          <h3 className="text-2xl font-semibold">Welcome to Ember</h3>
          <p className="text-base leading-relaxed text-muted-foreground">
            Start a chat, review your bots’ work and schedule recurring tasks. Each bot keeps its conversation on the computer where it runs.
          </p>
        </div>
      </div>

      <div className="flex flex-col gap-2" role="radiogroup" aria-label="How are you using Ember on this computer?">
        <p className="text-sm font-medium text-foreground">How will you use this computer?</p>
        {roles.map((role) => {
          const active = setupRole === role.id;
          return (
            <label
              key={role.id}
              className={cn(
                'flex cursor-pointer items-center gap-3 rounded-lg border px-3.5 py-2.5 text-left transition-colors focus-within:ring-2 focus-within:ring-ring',
                active
                  ? 'border-highlight bg-highlight/5'
                  : 'border-border/80 bg-background/60 hover:border-border hover:bg-muted/30'
              )}
            >
              <input type="radio" name="computer-role" checked={active} onChange={() => onSelectRole(role.id)} />
              <span><span className="block font-semibold text-foreground">{role.title}</span>
              <span className="text-sm text-muted-foreground">{role.detail}</span></span>
            </label>
          );
        })}
      </div>

      <details className="rounded-lg border border-border/70 bg-muted/20 px-3.5 py-2.5 text-sm text-muted-foreground">
        <summary className="cursor-pointer font-medium text-foreground">What are Kilns?</summary>
        <p className="mt-2 leading-relaxed">
          Kiln runs your bots and stores their conversations. Ember includes one on this computer. You can connect to another computer later in Settings → Computers.
        </p>
      </details>
    </div>
  );
}

function Connection({
  state,
  problem,
  retrying,
  onRetry,
  endpoints,
  instances,
  onChange,
  onAdded,
}: {
  state: OnboardingState;
  problem: string | null;
  retrying: boolean;
  onRetry: () => void;
  endpoints: PiEndpoint[];
  instances: Instance[];
  onChange: (patch: EmberSettingsPatch) => void;
  onAdded: () => void;
}) {
  return (
    <div className="flex flex-col gap-4">
      <h3 className="text-2xl font-semibold">Connect another computer</h3>
      <p className="text-base leading-relaxed text-muted-foreground">
        Ember runs locally on this computer out of the box, and you can also connect another Mac, Linux PC, or container so bots keep working even when your laptop is closed.
      </p>

      {state.localReady ? (
        <div className="flex items-start gap-2 rounded-lg border border-success/40 bg-success/5 px-3 py-2">
          <Check className="mt-0.5 size-4 flex-none text-success" />
          <div className="flex flex-col gap-0.5">
            <span className="text-base font-medium">Ready on this computer</span>
            <span className="text-base text-muted-foreground">
              Local Ember engine is running.
            </span>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2">
          <div className="flex items-start gap-2">
            <CircleAlert className="mt-0.5 size-4 flex-none text-destructive" />
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-base font-medium">Local engine is not ready yet</span>
              <span className="text-base leading-relaxed text-muted-foreground">
                {problem ?? 'Ember’s local engine isn’t answering yet. Choose Retry below, or connect another computer.'}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 pl-6">
            <Button size="sm" variant="secondary" onClick={onRetry} disabled={retrying}>
              {retrying ? <Loader2 className="animate-spin" /> : null}
              Retry
            </Button>
          </div>
        </div>
      )}

      <RemoteSetup endpoints={endpoints} instances={instances} onChange={onChange} onAdded={onAdded} />
    </div>
  );
}

function Token({
  state,
  compact,
  loadToken,
  onRefreshInstances,
}: {
  state: OnboardingState;
  compact: boolean;
  loadToken?: (options?: { rotate?: boolean }) => Promise<LocalHarnessToken>;
  onRefreshInstances?: () => void;
}) {
  const [expanded, setExpanded] = React.useState(!compact);
  return (
    <div className="flex flex-col gap-4">
      <h3 className="text-base font-semibold">Your token</h3>
      <p className="text-base leading-relaxed text-muted-foreground">
        This is the password another computer uses to connect to Ember here.
      </p>
      {compact && !expanded ? (
        <Button size="sm" variant="secondary" onClick={() => setExpanded(true)}>
          Show it
        </Button>
      ) : (
        <LocalTokenSettings
          canRotate={state.canRotate}
          onRefreshInstances={onRefreshInstances}
          {...(loadToken ? { loadToken } : {})}
        />
      )}
    </div>
  );
}

function RemoteSetup({ endpoints, instances, onChange, onAdded }: {
  endpoints: PiEndpoint[];
  instances: Instance[];
  onChange: (patch: EmberSettingsPatch) => void | Promise<unknown>;
  onAdded: () => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      <EndpointsInline endpoints={endpoints} instances={instances} onChange={onChange} onAdded={onAdded} />
    </div>
  );
}

const LazyEndpointsSettings = React.lazy(() => import('./EndpointsSettings'));

function EndpointsInline({
  endpoints,
  instances,
  onChange,
  onAdded,
}: {
  endpoints: PiEndpoint[];
  instances: Instance[];
  onChange: (patch: EmberSettingsPatch) => void | Promise<unknown>;
  onAdded: () => void;
}) {
  return (
    <React.Suspense fallback={<span className="text-base text-muted-foreground">Loading…</span>}>
      <LazyEndpointsSettings onboarding endpoints={endpoints} instances={instances} onChange={onChange} onRefreshInstances={onAdded} />
    </React.Suspense>
  );
}

function Providers({
  state,
  endpoints,
  instances,
  collapsed,
  onExpand,
  onConnected,
  instanceDefaults,
  onRefreshInstances,
  onRefreshModels,
  onProviderCatalog,
  providersReady,
}: {
  state: OnboardingState;
  endpoints: PiEndpoint[];
  instanceDefaults: Record<string, InstanceDefaults>;
  instances: Instance[];
  collapsed: boolean;
  onExpand: () => void;
  onConnected: () => void;
  onRefreshInstances: () => void;
  onRefreshModels: (instanceId: string, options?: { upstream?: boolean; providers?: readonly string[] }) => void;
  onProviderCatalog: (id: string, providers: PiProviderInfo[]) => void;
  providersReady: boolean;
}) {
  return (
    <div className="flex flex-col gap-4">
      {collapsed ? <Button variant="outline" onClick={onExpand} className="self-start">Add another provider</Button> : null}
      <div hidden={collapsed}>
      <h3 className="text-base font-semibold">{providersReady ? 'Other AI services' : 'Connect an AI service'}</h3>
      {!providersReady ? <p className="text-base text-muted-foreground">Sign in, paste an API key, or connect Ollama below, then pick a default model.</p> : null}
      {!providersReady ? <details className="my-3 rounded-lg bg-muted/40 px-3 py-2 text-muted-foreground">
          <summary className="cursor-pointer font-medium text-highlight">No token provider yet? Free tokens are available.</summary>
          <p className="my-2">{FREE_MODEL_TIP}</p>
          <button type="button" className="mr-4 underline" onClick={() => void window.ember.openExternal('https://openrouter.ai/settings/keys')}>Open OpenRouter</button>
          <button type="button" className="underline" onClick={() => void window.ember.openExternal('https://opencode.ai/zen')}>Open OpenCode</button>
      </details> : null}
      </div>
      <div hidden={collapsed}>
      <ProvidersSettings
        onboarding
        onConnected={onConnected}
        onProviderCatalog={onProviderCatalog}
        endpoints={endpoints}
        instances={instances}
        onProviderChange={(id, options) => { onRefreshInstances(); onRefreshModels(id, options); }}
        instanceDefaults={instanceDefaults}
        {...(state.targetInstanceId ? { initialEndpointId: state.targetInstanceId } : {})}
      />
      </div>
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
