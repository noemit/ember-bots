import * as React from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from './ui/dialog';
import { CheckCircle2, Loader2, LogIn, RefreshCw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import SecretInput from '@/components/ui/secret-input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { useStableCallback } from '@/lib/useStableCallback';
import { effectiveInstanceDefaultModel, withInstanceDefaultModel } from '@/lib/instanceDefaultModel';
import { TOKEN_PASS, VERCEL_GATEWAY, VERCEL_TOKEN_PASS } from '@/lib/modelGroups';
import { selectPopularProviders } from '@/lib/onboarding';
import {
  piImportOpenCodeProviders,
  piLoadProviders,
  piRefreshModels,
  piRemoveProvider,
  piSetProviderKey,
  piTestProvider,
  type PiOpenCodeImportCandidate,
  type PiProviderInfo,
} from '../piApi';
import { DEFAULT_MODEL, modelRefKey } from '../types';
import ModelPicker from './ModelPicker';
import type { ModelList } from '../api';
import type { HostProviderCandidate, InstanceDefaults, ModelRef, Instance, PiEndpoint } from '../types';
import ProviderSignInDialog from '@/components/ProviderSignInDialog';
import ProviderSharing from './ProviderSharing';
import ProvidersOverview from './ProvidersOverview';
import type { ModelRefreshOptions } from '@/lib/providerSharing';
import CustomProviders from './CustomProviders';
import OllamaSetup from './OllamaSetup';
import ProviderLogo from './ProviderLogo';

export type ProviderValidationSummary = {
  discoveredCount: number;
  validatedCount: number;
  untestedCount: number;
  testingCount: number;
  failedCount: number;
  unsupportedCount: number;
};

type Props = {
  inventory?: boolean;
  /** Suppresses the duplicate default-model summary when OnboardingWizard renders `#onboarding-default-model` above. */
  onboarding?: boolean;
  /** True when local models (Ollama/LM Studio) are already reachable during onboarding. */
  hasExternalProvider?: boolean;
  onConnected?: () => void;
  endpoints: PiEndpoint[];
  instances: Instance[];
  /**
   * Called after a credential changes (saved, removed, or signed in) for this host. The model list
   * a host offers is a *consequence* of which credentials it holds, so without this the pickers
   * kept offering models from a provider whose key had just been removed — and omitting the ones
   * a new key unlocked — until the next poll happened to land.
   */
  onProviderChange?: (endpointId: string, options?: ModelRefreshOptions) => Promise<unknown> | void;
  /**
   * Which host to show first. Set when the panel is opened *for* a host — the picker's "Add
   * providers…" from a session names its own instance — so the screen lands on the machine that
   * needs the credential rather than whichever endpoint happens to be first.
   */
  initialEndpointId?: string;
  instanceDefaults?: Record<string, InstanceDefaults>;
  onDefaultChange?: (endpointId: string, model: ModelRef | undefined) => void;
  onProviderCatalog?: (endpointId: string, providers: PiProviderInfo[]) => void;
  initialTestStates?: Record<string, ProviderTestState>;
  onTestStatesChange?: (endpointId: string, states: Record<string, ProviderTestState>) => void;
  onValidationChange?: (endpointId: string, summary: ProviderValidationSummary) => void;
};

const credentialLabel: Record<NonNullable<PiProviderInfo['credential']>, string> = {
  api_key: 'API key',
  oauth: 'Subscription',
};

const SUBSCRIPTION_PROVIDER_DISPLAY_NAMES: Record<string, string> = {
  'openai-codex': 'OpenAI Subscription',
  'github-copilot': 'GitHub Copilot Subscription',
  'kimi-coding': 'Kimi Subscription',
  'opencode-go': 'OpenCode Go Subscription',
};

const SUBSCRIPTION_PROVIDER_ORDER: readonly string[] = [
  'openai-codex',
  'github-copilot',
  'kimi-coding',
  'opencode-go',
  VERCEL_TOKEN_PASS,
];

const subscriptionRank = (provider: Pick<PiProviderInfo, 'id' | 'credential'>): number => {
  const index = SUBSCRIPTION_PROVIDER_ORDER.indexOf(provider.id);
  if (index >= 0) return index;
  return provider.credential === 'oauth' ? SUBSCRIPTION_PROVIDER_ORDER.length : Number.POSITIVE_INFINITY;
};

export const sortProvidersSubscriptionFirst = <T extends Pick<PiProviderInfo, 'id' | 'credential'>>(list: readonly T[]): T[] =>
  list
    .map((item, index) => ({ item, index, rank: subscriptionRank(item) }))
    .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.index - b.index))
    .map((entry) => entry.item);

export const providerDisplayName = (provider: Pick<PiProviderInfo, 'id' | 'name'>): string =>
  SUBSCRIPTION_PROVIDER_DISPLAY_NAMES[provider.id] ?? provider.name;

export type ProviderTestState =
  | { status: 'testing' }
  | { status: 'passed' }
  | { status: 'failed'; error: string }
  | { status: 'unsupported'; error: string };

/**
 * Provider credentials, one Hearth host at a time. `GET /providers` reports the saved credential
 * type or the host environment variable name; a key set here is written to that host's
 * `$HEARTH_HOME/auth.json` and is never sent back or rendered. Subscription sign-in runs on that
 * same host; this panel shows the browser link and polls for confirmed credential storage.
 */
export default function ProvidersSettings(props: Props) {
  const { endpoints, initialEndpointId } = props;
  const defaultId = endpoints.find(endpoint => endpoint.id === 'pi:local')?.id ?? endpoints[0]?.id ?? '';
  const [selection, setSelection] = React.useState({ initialEndpointId, id: initialEndpointId ?? defaultId });
  // Resolve changed deep links during render: an old host's controls must never paint under a new scope.
  const chosen = selection.initialEndpointId === initialEndpointId ? selection.id : initialEndpointId;
  const endpointId = endpoints.find(endpoint => endpoint.id === chosen)?.id ?? (chosen ? '' : defaultId);
  if (chosen && !endpointId) return <p role="status">That computer is no longer connected. Choose another computer in Settings.</p>;
  return (
    <div className="flex flex-col gap-4">
      {props.inventory && endpoints.length > 1 ? (
        <ProvidersOverview
          endpoints={endpoints}
          instances={props.instances}
          onProviderChange={props.onProviderChange}
          onSelectEndpoint={(id) => setSelection({ initialEndpointId, id })}
        />
      ) : null}
      <HostProvidersSettings
        {...props}
        key={endpointId}
        endpointId={endpointId}
        onEndpointChange={(id) => setSelection({ initialEndpointId, id })}
      />
    </div>
  );
}

const sanitizeFailureDetail = (error: unknown): string | undefined => {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const trimmed = raw.trim();
  if (!trimmed || /\b(HTTP\s*\d+|undefined|null|stack)\b/i.test(trimmed)) return undefined;
  return trimmed.replace(/!+$/, '');
};

export const formatProviderActionError = (
  hostLabel: string,
  providerName: string,
  action: 'save' | 'remove',
  error?: unknown,
): string => {
  const host = hostLabel.trim() || 'This Kiln';
  const detail = sanitizeFailureDetail(error);
  if (action === 'remove') {
    return `${host} could not remove ${providerName}’s saved credential${detail ? ` (${detail})` : ''}. Check that ${host} is answering and choose Remove credential again.`;
  }
  return `${host} could not save ${providerName}’s key${detail ? ` (${detail})` : ''}. Check that ${host} is answering and try Save key again.`;
};

export const formatEnvFallbackNotice = (
  hostLabel: string,
  providerName: string,
  envVar: string,
): string => {
  const host = hostLabel.trim() || 'this computer';
  return `Saved key removed from ${host}. ${providerName} now uses ${envVar} from the host environment — unset ${envVar} on the computer running this Kiln and restart Kiln to disconnect it completely.`;
};

/** A host transition remounts every credential draft, action and dialog together. */
function HostProvidersSettings({ inventory = false, onboarding = false, hasExternalProvider = false, onConnected, endpoints, instances, onProviderChange, instanceDefaults = {}, onDefaultChange, onProviderCatalog, initialTestStates, onTestStatesChange, onValidationChange, endpointId, onEndpointChange }: Props & { endpointId: string; onEndpointChange: (id: string) => void }) {
  const mounted = React.useRef(true);
  const reads = React.useRef(0);
  const defaultReads = React.useRef(0);
  const credentialField = React.useRef<HTMLInputElement>(null);
  const focusChosenCredential = React.useRef(false);
  React.useLayoutEffect(() => {
    mounted.current = true;
    const providerReads = reads;
    const modelReads = defaultReads;
    return () => { mounted.current = false; providerReads.current++; modelReads.current++; };
  }, []);
  const [providers, setProviders] = React.useState<PiProviderInfo[] | null>(null);
  const [defaultModel, setDefaultModel] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [drafts, setDrafts] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState<string | null>(null);
  /** The provider whose sign-in dialog is open, if any. */
  const [confirmation, setConfirmation] = React.useState<{ endpointId: string; providerName: string; providerId?: string; catalog: ModelList | null } | null>(null);
  const [choosingDefault, setChoosingDefault] = React.useState(false);
  const savedDefaultKey = instanceDefaults[endpointId]?.model ? modelRefKey(instanceDefaults[endpointId].model) : '';
  const previousDefaultKey = React.useRef(savedDefaultKey);
  React.useEffect(() => {
    if (previousDefaultKey.current === savedDefaultKey) return;
    previousDefaultKey.current = savedDefaultKey;
    if (onboarding && !choosingDefault && savedDefaultKey) {
      setConfirmation(null);
    }
  }, [onboarding, choosingDefault, savedDefaultKey]);
  const [adding, setAdding] = React.useState(false);
  const [showOtherProviders, setShowOtherProviders] = React.useState(false);
  const [showMoreProviders, setShowMoreProviders] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const search = query.trim().toLowerCase().replace(/[\s_-]+/g, '');
  const [dismissedProviders, setDismissedProviders] = React.useState<Set<string>>(() => new Set());
  const catalog = sortProvidersSubscriptionFirst(
    providers?.filter(provider => !provider.custom && provider.id !== 'ollama') ?? []
  );
  const matchesProvider = (provider: PiProviderInfo) =>
    [
      provider.id,
      provider.name,
      providerDisplayName(provider),
      provider.id === 'openai-codex' ? 'ChatGPT Codex' : '',
      provider.id === VERCEL_TOKEN_PASS ? `${TOKEN_PASS.title} Vercel` : '',
    ].some(name => name.toLowerCase().replace(/[\s_-]+/g, '').includes(search));
  const matches = catalog.filter(matchesProvider);
  const localTestProviderId = providers?.find((item) => item.id === 'ollama' || item.id === 'lmstudio')?.id;
  const localDiscoveredKey = localTestProviderId ?? 'local';
  const discoveredCatalog = catalog.filter(provider => (provider.credential || provider.envVar) && !dismissedProviders.has(provider.id));
  const discoveredIdSet = new Set(discoveredCatalog.map((provider) => provider.id));
  const customDiscovered = (providers?.filter(provider => provider.custom) ?? []).filter(provider => !dismissedProviders.has(provider.id));
  const localDiscovered = hasExternalProvider && !dismissedProviders.has(localDiscoveredKey);
  const hasDiscovered = discoveredCatalog.length > 0 || customDiscovered.length > 0 || localDiscovered;
  const popularProviders = selectPopularProviders(catalog, 5);
  const popularIdSet = new Set(popularProviders.map((provider) => provider.id));
  const orderedCatalog = sortProvidersSubscriptionFirst([
    ...popularProviders,
    ...catalog.filter((provider) => !popularIdSet.has(provider.id)),
  ]);
  const orderedOtherCatalog = orderedCatalog.filter((provider) => !discoveredIdSet.has(provider.id));
  const orderedOtherMatches = orderedOtherCatalog.filter(matchesProvider);
  const searchResultsCount = onboarding && hasDiscovered ? orderedOtherMatches.length : matches.length;
  const searchField = <div className="space-y-2">
    <input type="search" className="w-full rounded-md border bg-background px-3 py-2 text-base"
      aria-label="Find your AI provider" placeholder="Find your AI provider…" value={query}
      onChange={event => setQuery(event.target.value)}
      onKeyDown={event => {
        if (event.key !== 'Enter' || !searchResultsCount || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.currentTarget.closest('[data-provider-list]')?.querySelector<HTMLElement>('[data-provider-choice]')?.focus();
      }} />
    {search && !searchResultsCount ? <p role="status" className="text-sm text-muted-foreground">No matching provider. Try another name or clear the search.</p> : null}
  </div>;
  const [managing, setManaging] = React.useState<string | null>(null);
  const [removing, setRemoving] = React.useState<string | null>(null);
  const [removeError, setRemoveError] = React.useState<{ providerId: string; message: string } | null>(null);
  const [envFallbackNotices, setEnvFallbackNotices] = React.useState<Record<string, string>>({});
  const [openCodeCandidates, setOpenCodeCandidates] = React.useState<PiOpenCodeImportCandidate[]>([]);
  const [selectedOpenCode, setSelectedOpenCode] = React.useState<Set<string>>(() => new Set());
  const knownOpenCodeIds = React.useRef<Set<string>>(new Set());
  const [openCodeDismissed, setOpenCodeDismissed] = React.useState(false);
  const [importingOpenCode, setImportingOpenCode] = React.useState(false);
  const [openCodeError, setOpenCodeError] = React.useState<string | null>(null);
  const [openCodeNotice, setOpenCodeNotice] = React.useState<string | null>(null);
  const [hostCandidates, setHostCandidates] = React.useState<HostProviderCandidate[]>([]);
  const [selectedHostProviders, setSelectedHostProviders] = React.useState<Set<string>>(() => new Set());
  const knownHostProviderIds = React.useRef<Set<string>>(new Set());
  const [hostProvidersDismissed, setHostProvidersDismissed] = React.useState(false);
  const [copyingHostProviders, setCopyingHostProviders] = React.useState(false);
  const [hostCopyError, setHostCopyError] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!openCodeNotice) return;
    const timer = setTimeout(() => {
      setOpenCodeNotice(null);
    }, 4500);
    return () => clearTimeout(timer);
  }, [openCodeNotice]);
  const [signIn, setSignIn] = React.useState<PiProviderInfo | null>(null);
  const [shareOpenCodePair, setShareOpenCodePair] = React.useState(true);
  const [testStates, setTestStates] = React.useState<Record<string, ProviderTestState>>(() => initialTestStates ?? {});
  const testRequestSeq = React.useRef<Record<string, number>>({});

  const clearTestStates = React.useCallback((ids: readonly string[]) => {
    if (ids.length === 0) return;
    for (const id of ids) {
      testRequestSeq.current[id] = (testRequestSeq.current[id] ?? 0) + 1;
    }
    setTestStates((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const id of ids) {
        if (id in next) {
          delete next[id];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    setDismissedProviders((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const id of ids) {
        if (next.delete(id)) changed = true;
      }
      return changed ? next : prev;
    });
  }, []);

  const dismissProvider = React.useCallback((key: string) => {
    setDismissedProviders((prev) => {
      if (prev.has(key)) return prev;
      const next = new Set(prev);
      next.add(key);
      return next;
    });
    setManaging((current) => (current === key ? null : current));
    setRemoving((current) => (current === key ? null : current));
    setRemoveError((current) => (current?.providerId === key ? null : current));
  }, []);

  const testProvider = async (providerId: string, providerName: string, stateKey = providerId) => {
    if (busy !== null) return;
    const seq = (testRequestSeq.current[stateKey] ?? 0) + 1;
    testRequestSeq.current[stateKey] = seq;
    setTestStates((prev) => ({ ...prev, [stateKey]: { status: 'testing' } }));
    const id = endpointId;
    const hostLabel = endpointsRef.current.find((endpoint) => endpoint.id === id)?.label ?? 'This Kiln';
    const result = await piTestProvider(id, providerId);
    if (!mounted.current || testRequestSeq.current[stateKey] !== seq) return;
    if (result.ok) {
      setTestStates((prev) => ({ ...prev, [stateKey]: { status: 'passed' } }));
      return;
    }
    if (result.unsupported) {
      setTestStates((prev) => ({
        ...prev,
        [stateKey]: {
          status: 'unsupported',
          error: `${hostLabel} is running an older Kiln that can’t test logins live. Update this Kiln to verify credentials here, or test by sending a message.`,
        },
      }));
      return;
    }
    const detail = sanitizeFailureDetail(result.error);
    const error = detail
      ? detail
      : `${hostLabel} could not verify ${providerName}. Check the credential and test again.`;
    setTestStates((prev) => ({
      ...prev,
      [stateKey]: { status: 'failed', error },
    }));
  };

  // Stable identity, so the signing dialog's effects don't restart on every parent render.
  const notifyChanged = useStableCallback((id: string, options?: ModelRefreshOptions) => onProviderChange?.(id, options));

  const notifyCatalog = useStableCallback((id: string, providers: PiProviderInfo[]) => onProviderCatalog?.(id, providers));
  const notifyTestStates = useStableCallback((id: string, states: Record<string, ProviderTestState>) => onTestStatesChange?.(id, states));
  const notifyValidation = useStableCallback((id: string, summary: ProviderValidationSummary) => onValidationChange?.(id, summary));
  const endpointsRef = React.useRef(endpoints);
  endpointsRef.current = endpoints;

  type DiscoveredEntry =
    | { kind: 'catalog'; key: string; provider: PiProviderInfo }
    | { kind: 'custom'; key: string; provider: PiProviderInfo }
    | { kind: 'local'; key: string; testProviderId?: string };
  const discoveredEntries: DiscoveredEntry[] = [
    ...discoveredCatalog.map((provider): DiscoveredEntry => ({ kind: 'catalog', key: provider.id, provider })),
    ...customDiscovered.map((provider): DiscoveredEntry => ({ kind: 'custom', key: provider.id, provider })),
    ...(localDiscovered ? [{ kind: 'local' as const, key: localDiscoveredKey, testProviderId: localTestProviderId }] : []),
  ];

  let validatedCount = 0;
  let untestedCount = 0;
  let testingCount = 0;
  let failedCount = 0;
  let unsupportedCount = 0;
  for (const entry of discoveredEntries) {
    const status = testStates[entry.key]?.status;
    if (status === 'passed') validatedCount += 1;
    else if (status === 'testing') testingCount += 1;
    else if (status === 'failed') failedCount += 1;
    else if (status === 'unsupported') unsupportedCount += 1;
    else untestedCount += 1;
  }
  const discoveredCount = discoveredEntries.length;

  React.useEffect(() => {
    notifyTestStates(endpointId, testStates);
  }, [endpointId, testStates, notifyTestStates]);

  React.useEffect(() => {
    if (!onboarding) return;
    notifyValidation(endpointId, { discoveredCount, validatedCount, untestedCount, testingCount, failedCount, unsupportedCount });
  }, [onboarding, endpointId, discoveredCount, validatedCount, untestedCount, testingCount, failedCount, unsupportedCount, notifyValidation]);

  const load = React.useCallback(async (id: string): Promise<PiProviderInfo[] | null> => {
    if (!mounted.current) return null;
    if (!id) {
      setProviders(null);
      setOpenCodeCandidates([]);
      setSelectedOpenCode(new Set());
      knownOpenCodeIds.current = new Set();
      setHostCandidates([]);
      setSelectedHostProviders(new Set());
      knownHostProviderIds.current = new Set();
      return null;
    }
    const version = ++reads.current;
    setLoading(true);
    setError(null);
    const endpoint = endpointsRef.current.find((entry) => entry.id === id);
    const isContainerEndpoint = Boolean(endpoint?.container);
    const alreadyCopiedHostProviders = Boolean(endpoint?.container?.passthrough?.providers);
    const [catalog, rawHostCandidates] = await Promise.all([
      piLoadProviders(id),
      isContainerEndpoint && !alreadyCopiedHostProviders && window.ember?.listHostProvidersForContainer
        ? window.ember.listHostProvidersForContainer(id).catch(() => [])
        : Promise.resolve<HostProviderCandidate[]>([]),
    ]);
    if (!mounted.current || reads.current !== version) return null;
    if (!catalog) {
      setProviders(null);
      setDefaultModel(null);
      setOpenCodeCandidates([]);
      setSelectedOpenCode(new Set());
      knownOpenCodeIds.current = new Set();
      setHostCandidates([]);
      setSelectedHostProviders(new Set());
      knownHostProviderIds.current = new Set();
      notifyCatalog(id, []);
      setError((endpointsRef.current.find(endpoint => endpoint.id === id)?.label ?? 'This Kiln') + ' did not return its providers. Check its connection in Computers, then use Refresh providers above.');
      setLoading(false);
      return null;
    }
    const configuredIds = new Set(
      catalog.providers
        .filter((provider) => Boolean(provider.credential || provider.envVar))
        .map((provider) => provider.id)
    );
    const catalogIdSet = new Set(catalog.providers.map((provider) => provider.id));
    const availableHostCandidates = rawHostCandidates.filter(
      (candidate) => catalogIdSet.has(candidate.id) && !configuredIds.has(candidate.id)
    );
    setHostCandidates(availableHostCandidates);
    const prevKnownHostIds = knownHostProviderIds.current;
    knownHostProviderIds.current = new Set(availableHostCandidates.map((candidate) => candidate.id));
    setSelectedHostProviders((prev) => {
      const next = new Set<string>();
      for (const candidate of availableHostCandidates) {
        if (prevKnownHostIds.has(candidate.id)) {
          if (prev.has(candidate.id)) next.add(candidate.id);
        } else if (candidate.type === 'api_key') {
          next.add(candidate.id);
        }
      }
      return next;
    });
    const importable = catalog.openCodeImportable ?? [];
    setOpenCodeCandidates(importable);
    const prevKnownOpenCodeIds = knownOpenCodeIds.current;
    knownOpenCodeIds.current = new Set(importable.map((candidate) => candidate.id));
    setSelectedOpenCode((prev) => {
      const next = new Set<string>();
      for (const candidate of importable) {
        if (prevKnownOpenCodeIds.has(candidate.id)) {
          if (prev.has(candidate.id)) next.add(candidate.id);
        } else if (candidate.type === 'api_key') {
          next.add(candidate.id);
        }
      }
      return next;
    });
    setProviders(catalog.providers);
    notifyCatalog(id, catalog.providers);
    setDefaultModel(catalog.default ? `${catalog.default.provider} / ${catalog.default.modelId}` : null);
    setLoading(false);
    return catalog.providers;
  }, [notifyCatalog]);

  React.useEffect(() => {
    void load(endpointId);
  }, [endpointId, load]);

  const confirmDefault = async (id: string, providerName: string, providerId?: string) => {
    if (!mounted.current) return;
    if (onboarding) { onConnected?.(); return; }
    const version = ++defaultReads.current;
    setConfirmation({ endpointId: id, providerName, ...(providerId ? { providerId } : {}), catalog: null });
    const catalog = await piRefreshModels(id).catch(() => null);
    if (!mounted.current || defaultReads.current !== version) return;
    setConfirmation((current) => current?.endpointId === id ? { ...current, catalog } : current);
  };

  const save = async (provider: PiProviderInfo) => {
    if (busy !== null) return;
    const key = (drafts[provider.id] ?? '').trim();
    if (!key) return;
    setBusy(provider.id);
    setError(null);
    const id = endpointId;
    const hostLabel = endpoints.find(endpoint => endpoint.id === id)?.label ?? 'This Kiln';
    const result = await piSetProviderKey(id, provider.id, key);
    if (!mounted.current) return;
    if (!result.ok) {
      setBusy(null);
      setError(formatProviderActionError(hostLabel, provider.name, 'save', result.error));
      return;
    }
    const changedIds = [provider.id];
    const siblingId = provider.id === 'opencode' ? 'opencode-go' : provider.id === 'opencode-go' ? 'opencode' : null;
    const sibling = siblingId ? providers?.find((item) => item.id === siblingId && !item.credential) : undefined;
    if (shareOpenCodePair && sibling) {
      const pairedResult = await piSetProviderKey(id, sibling.id, key);
      if (!mounted.current) return;
      if (pairedResult.ok) changedIds.push(sibling.id);
    }
    setBusy(null);
    setDrafts((prev) => {
      const next = { ...prev };
      delete next[provider.id];
      return next;
    });
    setEnvFallbackNotices((prev) => {
      if (!(provider.id in prev)) return prev;
      const next = { ...prev };
      delete next[provider.id];
      return next;
    });
    setRemoving((current) => (current === provider.id ? null : current));
    setRemoveError((current) => (current?.providerId === provider.id ? null : current));
    clearTestStates(changedIds);
    await load(id);
    if (!mounted.current) return;
    notifyChanged(id, { upstream: true, providers: changedIds });
    if (onboarding) {
      void testProvider(provider.id, providerDisplayName(provider));
      if (sibling && changedIds.includes(sibling.id)) {
        void testProvider(sibling.id, providerDisplayName(sibling));
      }
    }
    await confirmDefault(id, provider.name, provider.id);
  };

  const remove = async (provider: PiProviderInfo) => {
    if (busy !== null) return;
    setBusy(provider.id);
    setError(null);
    setRemoveError(null);
    const id = endpointId;
    const hostLabel = endpoints.find(endpoint => endpoint.id === id)?.label ?? 'This Kiln';
    const result = await piRemoveProvider(id, provider.id);
    if (!mounted.current) return;
    if (!result.ok) {
      setBusy(null);
      setRemoveError({
        providerId: provider.id,
        message: formatProviderActionError(hostLabel, provider.name, 'remove', result.error),
      });
      return;
    }
    setRemoving((current) => (current === provider.id ? null : current));
    setRemoveError((current) => (current?.providerId === provider.id ? null : current));
    clearTestStates([provider.id]);
    setDrafts((prev) => {
      if (!(provider.id in prev)) return prev;
      const next = { ...prev };
      delete next[provider.id];
      return next;
    });
    setConfirmation((current) => {
      if (!current || current.endpointId !== id) return current;
      const matches = current.providerId === provider.id || current.providerName === provider.name;
      if (matches) setChoosingDefault(false);
      return matches ? null : current;
    });
    const reloaded = await load(id);
    if (!mounted.current) return;
    setBusy(null);
    const updated = reloaded?.find((item) => item.id === provider.id);
    if (!updated?.credential && !updated?.envVar) {
      setManaging((current) => (current === provider.id ? null : current));
      setEnvFallbackNotices((prev) => {
        if (!(provider.id in prev)) return prev;
        const next = { ...prev };
        delete next[provider.id];
        return next;
      });
    } else if (!updated.credential && updated.envVar) {
      if (onboarding) {
        dismissProvider(provider.id);
      } else {
        setEnvFallbackNotices((prev) => ({
          ...prev,
          [provider.id]: formatEnvFallbackNotice(hostLabel, providerDisplayName(provider), updated.envVar!),
        }));
      }
    }
    notifyChanged(id, { upstream: false });
  };

  const copyHostProviders = async () => {
    if (copyingHostProviders || busy !== null || !window.ember?.copyHostProvidersToContainer) return;
    const selected = hostCandidates
      .filter((candidate) => selectedHostProviders.has(candidate.id))
      .map((candidate) => candidate.id);
    if (selected.length === 0) return;
    const id = endpointId;
    const hostLabel = endpointsRef.current.find((endpoint) => endpoint.id === id)?.label ?? 'your container';
    setCopyingHostProviders(true);
    setHostCopyError(null);
    setOpenCodeNotice(null);
    const result = await window.ember.copyHostProvidersToContainer(id, selected, true);
    if (!mounted.current) return;
    setCopyingHostProviders(false);
    if (!result.ok || result.copied.length === 0) {
      setHostCopyError(
        result.message || `Ember couldn’t copy those credentials into ${hostLabel}. Check that ${hostLabel} is running and try again.`
      );
      return;
    }
    const names = result.copied.map((providerId) => {
      const match = providers?.find((item) => item.id === providerId);
      return providerDisplayName({ id: providerId, name: match?.name ?? providerId });
    });
    setOpenCodeNotice(
      `Copied ${names.join(', ')} to ${hostLabel}.${result.failed.length > 0 ? ` ${result.failed.length} could not be copied.` : ''}`
    );
    clearTestStates(result.copied);
    setDismissedProviders((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const providerId of result.copied) {
        if (next.delete(providerId)) changed = true;
      }
      return changed ? next : prev;
    });
    await notifyChanged(id);
    const refreshed = await load(id);
    if (!mounted.current) return;
    if (onboarding) {
      for (const providerId of result.copied) {
        const match = refreshed?.find((item) => item.id === providerId);
        void testProvider(providerId, providerDisplayName({ id: providerId, name: match?.name ?? providerId }));
      }
    }
    await confirmDefault(id, names.join(', '), result.copied.length === 1 ? result.copied[0] : undefined);
  };

  const importOpenCode = async () => {
    const selectedIds = openCodeCandidates
      .filter((candidate) => selectedOpenCode.has(candidate.id))
      .map((candidate) => candidate.id);
    if (selectedIds.length === 0 || importingOpenCode || busy !== null) return;
    const id = endpointId;
    const hostLabel = endpoints.find((endpoint) => endpoint.id === id)?.label ?? 'This Kiln';
    setImportingOpenCode(true);
    setOpenCodeError(null);
    setOpenCodeNotice(null);
    const result = await piImportOpenCodeProviders(id, selectedIds);
    if (!mounted.current) return;
    setImportingOpenCode(false);
    if (!result.ok) {
      const detail = sanitizeFailureDetail(result.error);
      setOpenCodeError(
        `${hostLabel} could not import OpenCode credentials${detail ? ` (${detail})` : ''}. Check that ${hostLabel} is running, then select Import selected again.`
      );
      return;
    }
    const importedNames = result.imported.map((importedId) => {
      const match = openCodeCandidates.find((candidate) => candidate.id === importedId);
      return match ? providerDisplayName(match) : importedId;
    });
    clearTestStates(result.imported);
    await load(id);
    if (!mounted.current) return;
    notifyChanged(id);
    if (onboarding) {
      for (const importedId of result.imported) {
        const match = openCodeCandidates.find((candidate) => candidate.id === importedId);
        void testProvider(importedId, match ? providerDisplayName(match) : importedId);
      }
    }
    if (result.imported.length > 0) {
      setOpenCodeNotice(`Imported ${importedNames.join(', ')} to ${hostLabel}. Your OpenCode setup was not changed.`);
      if (result.imported.length === 1 && !onboarding && onDefaultChange) {
        await confirmDefault(id, importedNames[0]!, result.imported[0]);
      }
    } else {
      setOpenCodeNotice(`No new OpenCode credentials were imported to ${hostLabel}. Existing credentials stay unchanged.`);
    }
  };

  const hostLabel = endpoints.find((endpoint) => endpoint.id === endpointId)?.label ?? 'this computer';

  if (endpoints.length === 0) {
    return (
      <p className="text-[12px] text-muted-foreground">
        Connect a Kiln in Computers first. Credentials live on each computer or container, not in this
        window.
      </p>
    );
  }

  if (!window.ember.piRequest) {
    return (
      <p className="text-[12px] text-muted-foreground">
        This Ember cannot reach Kiln’s provider API. Open a current Ember desktop app to manage provider credentials.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-3" data-provider-list="">
      <div className="flex flex-wrap items-center gap-2">
        {inventory ? (
          <Button
            size="sm"
            disabled={loading || !providers}
            onClick={() => { focusChosenCredential.current = false; setQuery(''); setAdding(true); }}
          >
            Add new provider
          </Button>
        ) : null}
        {!onboarding && endpoints.length > 1 ? <>
        <span className="text-xs text-muted-foreground">Providers on</span>
        <Select value={endpointId} onValueChange={onEndpointChange}>
          <SelectTrigger size="sm" className="min-w-0 flex-1 text-xs" aria-label="Computer or container for providers">
            <SelectValue placeholder="Select a computer or container" />
          </SelectTrigger>
          <SelectContent>
            {endpoints.map((endpoint) => {
              const status = instances.find((instance) => instance.id === endpoint.id)?.status;
              return (
                <SelectItem key={endpoint.id} value={endpoint.id}>
                  {endpoint.label}
                  {status && status !== 'ready' ? ` (${status === 'unreachable' ? 'down' : status})` : ''}
                </SelectItem>
              );
            })}
          </SelectContent>
        </Select>
        </> : endpoints.length === 1 && endpointId !== 'pi:local' ? <span className="text-sm">Providers on {endpoints[0].label}</span> : null}
        <Button
          size="icon-sm"
          variant="ghost"
          className="ml-auto"
          onClick={() => { setOpenCodeDismissed(false); setOpenCodeError(null); void load(endpointId); }}
          disabled={loading}
          aria-label="Refresh providers"
        >
          <RefreshCw className={cn(loading && 'animate-spin')} />
        </Button>
      </div>

      {!onboarding ? <p className="text-xs text-muted-foreground">Credentials stay on the selected computer. Keys stay hidden here.</p> : null}
      {!onboarding && (defaultModel || instanceDefaults[endpointId]?.model) ? (
        <p className="text-[11px] text-muted-foreground">New chats default to {instanceDefaults[endpointId]?.model ? modelRefKey(instanceDefaults[endpointId].model) : defaultModel}.</p>
      ) : null}
      {confirmation?.endpointId === endpointId && onDefaultChange ? (
        <div className="flex flex-col gap-2 rounded-lg border border-highlight/30 bg-highlight/5 p-3" role="region" aria-label="Default model for new chats">
          <p className="text-xs">{confirmation.providerName} is connected. Which model should new chats on {endpoints.find((endpoint) => endpoint.id === endpointId)?.label ?? 'this computer'} use?</p>
          <p className="text-xs text-muted-foreground">Current default: {instanceDefaults[endpointId]?.model ? modelRefKey(instanceDefaults[endpointId].model) : onboarding ? 'None chosen yet' : defaultModel ?? 'Server default'}</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => { setConfirmation(null); setChoosingDefault(false); }}>Keep current default</Button>
            <Button variant="secondary" disabled={!confirmation.catalog} onClick={() => setChoosingDefault(true)}>Choose default model</Button>
            {!confirmation.catalog ? <Button variant="ghost" onClick={() => void confirmDefault(endpointId, confirmation.providerName)}>Refresh models</Button> : null}
          </div>
        </div>
      ) : null}
      {confirmation?.catalog && choosingDefault && onDefaultChange ? (
        <ModelPicker open collapseProviders recentModels={[]} models={confirmation.catalog.models} value={instanceDefaults[endpointId]?.model ? modelRefKey(instanceDefaults[endpointId].model) : DEFAULT_MODEL} defaultModelId={confirmation.catalog.defaultModelId}
          instanceDefaultModelId={effectiveInstanceDefaultModel(instanceDefaults[confirmation.endpointId], confirmation.catalog.defaultModelId)}
          onSetInstanceDefault={(model) => onDefaultChange(confirmation.endpointId, withInstanceDefaultModel(instanceDefaults[confirmation.endpointId], model).model)}
          onRefresh={async () => {
            const next = await piRefreshModels(confirmation.endpointId).catch(() => null);
            if (!next || !mounted.current) return;
            setConfirmation((current) => current?.endpointId === confirmation.endpointId ? { ...current, catalog: next } : current);
            notifyChanged(confirmation.endpointId);
          }}
          onOpenChange={(nextOpen) => {
            setChoosingDefault(nextOpen);
            if (!nextOpen && onboarding && instanceDefaults[endpointId]?.model) {
              setConfirmation(null);
            }
          }} onSelect={(key, variant) => {
          const model = confirmation.catalog?.models.find((entry) => modelRefKey(entry) === key);
          if (key !== DEFAULT_MODEL && !model) return;
          onDefaultChange(confirmation.endpointId, model ? { providerID: model.providerID, modelID: model.modelID, ...(variant ? { variant } : {}) } : undefined);
          setChoosingDefault(false);
          setConfirmation(null);
        }} />
      ) : null}
      {error ? <p className="text-[11.5px] text-destructive">{error}</p> : null}
      {openCodeNotice ? (
        <div
          role="status"
          data-testid="opencode-import-toast"
          className="pointer-events-none fixed bottom-6 left-1/2 z-[60] flex max-w-[min(92vw,34rem)] -translate-x-1/2 items-center gap-2 rounded-full border border-border/70 bg-popover px-4 py-2 text-xs text-popover-foreground shadow-lg"
        >
          <CheckCircle2 className="size-3.5 flex-none text-success" aria-hidden="true" />
          <span>{openCodeNotice}</span>
        </div>
      ) : null}
      {!onboarding && openCodeCandidates.length > 0 && !openCodeDismissed ? (
        <div className="flex flex-col gap-2">
          <h4 className="text-sm font-semibold text-foreground">Optional: Import your logins and keys from OpenCode</h4>
          <div
            role="region"
            aria-label="Import OpenCode credentials"
            className="flex flex-col gap-2 rounded-lg border bg-muted/30 p-3 text-xs"
          >
            <p className="text-foreground">
              Saved OpenCode credentials were found on {hostLabel}. Choose any you want to copy into Ember — your OpenCode setup won’t change.
            </p>
            <div className="flex flex-col gap-1.5">
              {openCodeCandidates.map((candidate) => (
                <label key={candidate.id} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={selectedOpenCode.has(candidate.id)}
                    disabled={importingOpenCode || busy !== null}
                    onChange={(event) => {
                      const checked = event.target.checked;
                      setSelectedOpenCode((prev) => {
                        const next = new Set(prev);
                        if (checked) next.add(candidate.id);
                        else next.delete(candidate.id);
                        return next;
                      });
                    }}
                  />
                  <span className="font-medium text-foreground">{providerDisplayName(candidate)}</span>
                  <span className="text-muted-foreground">
                    {candidate.type === 'oauth' ? 'Subscription sign-in' : 'API key'}
                  </span>
                </label>
              ))}
            </div>
            {openCodeCandidates.some((candidate) => candidate.type === 'oauth') ? (
              <p className="text-muted-foreground">
                OAuth sign-ins are unchecked by default. Signing in separately in Ember avoids token refresh conflicts with OpenCode.
              </p>
            ) : null}
            {openCodeError ? <p role="alert" className="text-destructive">{openCodeError}</p> : null}
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                disabled={selectedOpenCode.size === 0 || importingOpenCode || busy !== null}
                onClick={() => void importOpenCode()}
              >
                {importingOpenCode ? 'Importing…' : 'Import selected'}
              </Button>
              <Button
                variant="ghost"
                disabled={importingOpenCode}
                onClick={() => {
                  setOpenCodeDismissed(true);
                  setOpenCodeError(null);
                }}
              >
                Not now
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {loading && !providers ? (
        <p className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
          <Loader2 className="size-3 animate-spin" /> Loading providers…
        </p>
      ) : null}

      {providers && providers.length === 0 ? (
        <p className="text-[12px] text-muted-foreground">{endpoints.find(endpoint => endpoint.id === endpointId)?.label ?? 'This Kiln'} reported no providers. Use Refresh providers above, or check its connection in Computers.</p>
      ) : null}

      {inventory ? <div className="flex items-center justify-between gap-3 border-t pt-4">
        <div><h3 className="text-base font-semibold">Your providers</h3><p className="mt-1 text-xs text-muted-foreground">{providers?.filter(provider => provider.credential || provider.envVar).length ?? 0} configured</p></div>
      </div> : null}
      {inventory && providers && !providers.some(provider => provider.credential || provider.envVar) ? <p className="rounded-lg border p-5 text-sm text-muted-foreground">No provider credentials configured on {endpoints.find(endpoint => endpoint.id === endpointId)?.label ?? 'this computer'} yet. Choose Add provider to connect one.</p> : null}
      {(() => {
        const renderStatusCheck = (stateKey: string, name: string) => {
          const testState = testStates[stateKey];
          const failed = testState?.status === 'failed';
          const unsupported = testState?.status === 'unsupported';
          return (
            <CheckCircle2
              className={cn(
                'size-4 flex-none',
                failed ? 'text-destructive' : unsupported ? 'text-muted-foreground' : 'text-success'
              )}
              data-provider-check={failed ? 'failed' : unsupported ? 'unsupported' : 'ok'}
              aria-label={
                failed
                  ? `${name} test failed`
                  : unsupported
                    ? `${name} could not be tested on this Kiln`
                    : testState?.status === 'passed'
                      ? `${name} verified`
                      : `${name} configured`
              }
            />
          );
        };

        const renderTestButton = (providerId: string, name: string, stateKey = providerId) => {
          const testState = testStates[stateKey];
          if (testState?.status === 'passed') {
            return (
              <span
                className="flex-none px-2 text-xs font-medium text-success"
                data-provider-test-status="validated"
              >
                Validated
              </span>
            );
          }
          if (testState?.status === 'failed') {
            return (
              <span
                className="flex-none px-2 text-xs font-medium text-destructive"
                data-provider-test-status="errored"
              >
                Errored
              </span>
            );
          }
          if (testState?.status === 'unsupported') {
            return (
              <span
                className="flex-none px-2 text-xs font-medium text-muted-foreground"
                data-provider-test-status="unsupported"
              >
                Can’t test
              </span>
            );
          }
          const isTesting = testState?.status === 'testing';
          return (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy !== null || isTesting}
              onClick={() => { void testProvider(providerId, name, stateKey); }}
              aria-label={`Test ${name}`}
            >
              {isTesting ? (
                <>
                  <Loader2 className="size-3.5 animate-spin" />
                  Testing…
                </>
              ) : (
                'Test'
              )}
            </Button>
          );
        };

        const renderProviderCard = (provider: PiProviderInfo, compactDiscovered = false) => {
          const displayName = providerDisplayName(provider);
          const draft = drafts[provider.id] ?? '';
          const isBusy = busy === provider.id;
          const testState = compactDiscovered ? testStates[provider.id] : undefined;
          const showControls = compactDiscovered ? managing === provider.id : (!inventory || managing === provider.id);
          return (
            <div key={provider.id} tabIndex={-1} data-provider-choice="" data-provider-id={provider.id} className={cn('rounded-lg border bg-muted/30 focus-visible:ring-2 focus-visible:ring-ring', compactDiscovered && !showControls ? 'px-4 py-3' : 'px-4 py-4')}>
              <div className="flex flex-wrap items-center gap-2.5">
                <ProviderLogo providerId={provider.id} />
                <span className="flex min-w-0 flex-1 basis-24 items-center gap-1.5 text-sm font-medium" title={provider.id}>
                  <span className="truncate">{displayName}</span>
                  {compactDiscovered ? renderStatusCheck(provider.id, displayName) : null}
                </span>
                {provider.credential ? (
                  <span className="flex-none rounded border border-border/60 bg-background/80 px-1.5 py-0.5 text-[10.5px] text-foreground">
                    {credentialLabel[provider.credential]} saved
                  </span>
                ) : provider.envVar ? (
                  <span className="flex-none rounded border border-border/60 bg-background/80 px-1.5 py-0.5 text-[10.5px] text-foreground" title={provider.envVar}>
                    Environment Key
                  </span>
                ) : (
                  <span className="flex-none text-[10.5px] text-muted-foreground">No saved credential</span>
                )}
                {compactDiscovered ? renderTestButton(provider.id, displayName) : null}
                {inventory || compactDiscovered ? <Button size={compactDiscovered ? 'sm' : 'default'} variant="ghost" aria-expanded={managing === provider.id} disabled={busy !== null} onClick={() => { setManaging(managing === provider.id ? null : provider.id); setRemoving(null); setRemoveError(null); }} aria-label={'Manage ' + displayName}>{managing === provider.id ? 'Done' : 'Manage'}</Button> : null}
                {compactDiscovered ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-muted-foreground hover:text-destructive"
                    onClick={() => {
                      if (provider.credential) {
                        setRemoveError(null);
                        setRemoving(provider.id);
                      } else {
                        dismissProvider(provider.id);
                      }
                    }}
                    disabled={busy !== null}
                    aria-label={`Forget ${displayName}`}
                  >
                    {isBusy ? <Loader2 className="size-3.5 animate-spin" /> : 'Forget'}
                  </Button>
                ) : provider.credential ? (
                  <Button
                    size="icon"
                    variant="ghost"
                    onClick={() => { setRemoveError(null); setRemoving(provider.id); }}
                    disabled={busy !== null}
                    aria-label={`Remove credential for ${displayName}`}
                  >
                    {isBusy ? <Loader2 className="animate-spin" /> : <Trash2 />}
                  </Button>
                ) : null}
              </div>
              {testState?.status === 'failed' ? (
                <p role="alert" className="mt-1.5 break-words text-xs text-destructive">{testState.error}</p>
              ) : testState?.status === 'unsupported' ? (
                <p role="status" className="mt-1.5 break-words text-xs text-muted-foreground">{testState.error}</p>
              ) : null}
              {!provider.credential && envFallbackNotices[provider.id] && provider.envVar ? (
                <p role="status" className="mt-1 break-words text-xs text-muted-foreground">{envFallbackNotices[provider.id]}</p>
              ) : provider.envVar && (!compactDiscovered || showControls) ? (
                <p className="mt-1 break-words text-xs text-muted-foreground">Kiln uses <code>{provider.envVar}</code>. To disconnect, unset it on the computer running this Kiln and restart Kiln.</p>
              ) : null}
              {removing === provider.id ? <div className="mt-3 space-y-2 rounded border p-3 text-xs" role="group" aria-label={(compactDiscovered ? 'Forget ' : 'Remove ') + displayName}>
                <p>{compactDiscovered ? `Forget ${displayName} in Ember${endpointId !== 'pi:local' ? ` on ${hostLabel}` : ''}?` : `Remove ${displayName}’s saved credential from Ember${endpointId !== 'pi:local' ? ` on ${hostLabel}` : ''}?`} Chat history, other connections, and other apps such as OpenCode stay unchanged.</p>
                {(instanceDefaults[endpointId]?.model?.providerID === provider.id || defaultModel?.startsWith(provider.id + ' / ')) ? <p className="text-warning">This provider supplies the default model. New chats may need another model or a new credential. Ember won’t choose a replacement.</p> : null}
                {removeError?.providerId === provider.id ? <p role="alert" className="text-destructive">{removeError.message}</p> : null}
                <div className="flex flex-wrap gap-2">
                  <Button variant="destructive" disabled={isBusy} onClick={() => { void remove(provider); }}>{isBusy ? (compactDiscovered ? 'Forgetting…' : 'Removing…') : (compactDiscovered ? 'Forget' : 'Remove credential')}</Button>
                  <Button variant="ghost" disabled={isBusy} onClick={() => { setRemoving(null); setRemoveError(null); }}>{compactDiscovered ? 'Keep' : 'Keep credential'}</Button>
                </div>
              </div> : null}
              {provider.id === VERCEL_TOKEN_PASS && showControls ? (
                <p className="mt-1 text-xs text-muted-foreground">
                  Paste a Vercel API key restricted to Token Pass in Vercel so requests use your Token Pass allowance without spending AI Gateway credits.
                </p>
              ) : null}
              {provider.id === VERCEL_GATEWAY && showControls ? (
                <p className="mt-1 text-xs text-muted-foreground">
                  Uses the full Vercel AI Gateway catalog. For a dedicated Token Pass key, use Vercel Token Pass instead.
                </p>
              ) : null}
              {showControls ? <>
              {provider.signIn ? (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <Button
                    variant="secondary"
                    onClick={() => setSignIn(provider)}
                    disabled={isBusy}
                    className="max-w-full min-w-0"
                  >
                    {isBusy ? <Loader2 className="animate-spin" /> : <LogIn />}
                    <span className="truncate">
                      {provider.credential ? 'Sign in again' : provider.signIn.label}
                    </span>
                  </Button>
                  {provider.signIn.pending ? (
                    <span className="flex-none text-[10.5px] text-muted-foreground">signing in…</span>
                  ) : null}
                </div>
              ) : null}
              {provider.id !== 'openai-codex' ? (
                <>
                  <div className="mt-2 flex items-center gap-2">
                    <SecretInput
                      ref={credentialField}
                      autoFocus={inventory}
                      value={draft}
                      onChange={(event) => setDrafts((prev) => ({ ...prev, [provider.id]: event.target.value }))}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          void save(provider);
                        }
                      }}
                      placeholder={provider.credential === 'oauth' ? 'Or paste an API key instead' : provider.credential === 'api_key' ? 'Paste a new API key to replace' : 'Paste API key'}
                      autoComplete="off"
                      aria-label={`API key for ${provider.name}`}
                      className="flex-1"
                    />
                    <Button variant="secondary" onClick={() => void save(provider)} disabled={busy !== null || !draft.trim()}>
                      Save key
                    </Button>
                  </div>
                  {(provider.id === 'opencode' && providers?.some((item) => item.id === 'opencode-go' && !item.credential)) ||
                  (provider.id === 'opencode-go' && providers?.some((item) => item.id === 'opencode' && !item.credential)) ? (
                    <label className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
                      <input
                        type="checkbox"
                        checked={shareOpenCodePair}
                        disabled={isBusy}
                        onChange={(event) => setShareOpenCodePair(event.target.checked)}
                      />
                      Also use this key for {provider.id === 'opencode' ? 'OpenCode Go' : 'OpenCode Zen'}
                    </label>
                  ) : null}
                </>
              ) : null}
              </> : null}
            </div>
          );
        };

        const extraProviderSections = (
          <>
            <details className="border-t pt-4"><summary className="cursor-pointer py-2 text-sm font-medium">Local models · Ollama</summary>
            <OllamaSetup key={'ollama-' + endpointId} endpointId={endpointId} hostName={endpoints.find(endpoint => endpoint.id === endpointId)?.label ?? 'this Kiln'} onChange={async connected => {
              const reloaded = await load(endpointId);
              if (!mounted.current) return;
              if (onboarding && connected) {
                const key = reloaded?.find((item) => item.id === 'ollama' || item.id === 'lmstudio')?.id ?? localDiscoveredKey;
                setTestStates((prev) => ({ ...prev, [key]: { status: 'passed' } }));
              }
              notifyChanged(endpointId);
              if (connected) await confirmDefault(endpointId, 'Ollama');
            }} />
            </details>
            <CustomProviders key={endpointId} endpointId={endpointId} hostName={endpoints.find(endpoint => endpoint.id === endpointId)?.label ?? 'this Kiln'} onChange={async (name) => {
              const reloaded = await load(endpointId);
              if (!mounted.current) return;
              if (onboarding && name && reloaded) {
                const match = reloaded.find((item) => item.custom && item.name === name);
                if (match) void testProvider(match.id, match.name, match.id);
              }
              notifyChanged(endpointId, { upstream: false });
              if (name) await confirmDefault(endpointId, name);
            }} />
          </>
        );

        const openCodeImportBox = openCodeCandidates.length > 0 && !openCodeDismissed ? (
          <div className="flex flex-col gap-2">
            <h4 className="text-sm font-semibold text-foreground">Optional: Import your logins and keys from OpenCode</h4>
            <div
              role="region"
              aria-label="Import OpenCode credentials"
              className="flex flex-col gap-2 rounded-lg border bg-muted/30 p-3 text-xs"
            >
              <p className="text-foreground">
                Saved OpenCode credentials were found on {hostLabel}. Choose any you want to copy into Ember — your OpenCode setup won’t change.
              </p>
              <div className="flex flex-col gap-1.5">
                {openCodeCandidates.map((candidate) => (
                  <label key={candidate.id} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={selectedOpenCode.has(candidate.id)}
                      disabled={importingOpenCode || busy !== null}
                      onChange={(event) => {
                        const checked = event.target.checked;
                        setSelectedOpenCode((prev) => {
                          const next = new Set(prev);
                          if (checked) next.add(candidate.id);
                          else next.delete(candidate.id);
                          return next;
                        });
                      }}
                    />
                    <span className="font-medium text-foreground">{providerDisplayName(candidate)}</span>
                    <span className="text-muted-foreground">
                      {candidate.type === 'oauth' ? 'Subscription sign-in' : 'API key'}
                    </span>
                  </label>
                ))}
              </div>
              {openCodeCandidates.some((candidate) => candidate.type === 'oauth') ? (
                <p className="text-muted-foreground">
                  OAuth sign-ins are unchecked by default. Signing in separately in Ember avoids token refresh conflicts with OpenCode.
                </p>
              ) : null}
              {openCodeError ? <p role="alert" className="text-destructive">{openCodeError}</p> : null}
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  disabled={selectedOpenCode.size === 0 || importingOpenCode || busy !== null}
                  onClick={() => void importOpenCode()}
                >
                  {importingOpenCode ? 'Importing…' : 'Import selected'}
                </Button>
                <Button
                  variant="ghost"
                  disabled={importingOpenCode}
                  onClick={() => {
                    setOpenCodeDismissed(true);
                    setOpenCodeError(null);
                  }}
                >
                  Not now
                </Button>
              </div>
            </div>
          </div>
        ) : null;

        const activeHostLabel = endpoints.find((endpoint) => endpoint.id === endpointId)?.label ?? 'your container';
        const hostSourceLabel = (candidate: HostProviderCandidate) => {
          if (candidate.source === 'env') return candidate.envVar ? `Environment Key (${candidate.envVar})` : 'Environment Key';
          if (candidate.source === 'opencode') return candidate.type === 'oauth' ? 'OpenCode subscription' : 'OpenCode API key';
          return candidate.type === 'oauth' ? 'Saved locally (Subscription)' : 'Saved locally';
        };
        const hostProvidersImportBox = !hostProvidersDismissed && hostCandidates.length > 0 ? (
          <div className="flex flex-col gap-2" data-testid="host-providers-import">
            <h4 className="text-sm font-semibold text-foreground">
              Found on this computer
            </h4>
            <div className="space-y-3 rounded-lg border border-highlight/30 bg-highlight/[0.04] p-4 text-xs">
              <div className="space-y-1">
                <p className="font-medium text-foreground">
                  Move your local providers into {activeHostLabel}
                </p>
                <p className="text-muted-foreground">
                  Ember detected {hostCandidates.length === 1 ? 'a provider' : `${hostCandidates.length} providers`} on this computer. Select which ones to copy into {activeHostLabel} so your sandboxed bots can use them.
                </p>
              </div>
              <div className="space-y-1.5">
                {hostCandidates.map((candidate) => {
                  const catalogMatch = providers?.find((item) => item.id === candidate.id);
                  const displayName = providerDisplayName({
                    id: candidate.id,
                    name: catalogMatch?.name ?? candidate.id,
                  });
                  return (
                    <label key={candidate.id} className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={selectedHostProviders.has(candidate.id)}
                        disabled={copyingHostProviders || busy !== null}
                        onChange={(event) => {
                          const checked = event.target.checked;
                          setSelectedHostProviders((prev) => {
                            const next = new Set(prev);
                            if (checked) next.add(candidate.id);
                            else next.delete(candidate.id);
                            return next;
                          });
                        }}
                      />
                      <ProviderLogo providerId={candidate.id} />
                      <span className="font-medium text-foreground">{displayName}</span>
                      <span className="text-muted-foreground">{hostSourceLabel(candidate)}</span>
                    </label>
                  );
                })}
              </div>
              {hostCandidates.some((candidate) => candidate.type === 'oauth') ? (
                <p className="text-muted-foreground">
                  Subscription sign-ins are unchecked by default. Signing in separately inside {activeHostLabel} avoids token refresh conflicts.
                </p>
              ) : null}
              {hostCopyError ? <p role="alert" className="text-destructive">{hostCopyError}</p> : null}
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  disabled={selectedHostProviders.size === 0 || copyingHostProviders || busy !== null}
                  onClick={() => void copyHostProviders()}
                >
                  {copyingHostProviders ? `Copying to ${activeHostLabel}…` : `Copy to ${activeHostLabel}`}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={copyingHostProviders}
                  onClick={() => {
                    setHostProvidersDismissed(true);
                    setHostCopyError(null);
                  }}
                >
                  Not now
                </Button>
              </div>
            </div>
          </div>
        ) : null;

        if (onboarding) {
          if (!providers) return null;
          if (hasDiscovered) {
            const untestedEntries = discoveredEntries.filter((entry) => {
              if (testStates[entry.key]) return false;
              return entry.kind !== 'local' || Boolean(entry.testProviderId);
            });
            const testAll = () => {
              for (const entry of untestedEntries) {
                if (entry.kind === 'catalog') {
                  void testProvider(entry.provider.id, providerDisplayName(entry.provider), entry.key);
                } else if (entry.kind === 'custom') {
                  void testProvider(entry.provider.id, entry.provider.name, entry.key);
                } else if (entry.testProviderId) {
                  void testProvider(entry.testProviderId, 'Local models (Ollama / LM Studio)', entry.key);
                }
              }
            };

            return (
              <>
                <div className="flex flex-col gap-2" data-testid="onboarding-discovered-providers">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-sm font-semibold text-foreground">Discovered providers</h4>
                    {untestedEntries.length >= 2 ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy !== null}
                        onClick={testAll}
                      >
                        Test all
                      </Button>
                    ) : null}
                  </div>
                  {discoveredEntries.map((entry) => {
                    if (entry.kind === 'catalog') {
                      return renderProviderCard(entry.provider, true);
                    }
                    if (entry.kind === 'custom') {
                      const testState = testStates[entry.key];
                      return (
                        <div key={entry.key} data-provider-id={entry.provider.id} className="rounded-lg border bg-muted/30 px-4 py-3">
                          <div className="flex flex-wrap items-center gap-2.5">
                            <ProviderLogo providerId={entry.provider.id} />
                            <span className="flex min-w-0 flex-1 basis-24 items-center gap-1.5 text-sm font-medium">
                              <span className="truncate">{entry.provider.name}</span>
                              {renderStatusCheck(entry.key, entry.provider.name)}
                            </span>
                            <span className="flex-none rounded border border-border/60 bg-background/80 px-1.5 py-0.5 text-[10.5px] text-foreground">Custom provider</span>
                            {renderTestButton(entry.provider.id, entry.provider.name, entry.key)}
                            <Button
                              size="sm"
                              variant="ghost"
                              className="text-muted-foreground hover:text-destructive"
                              onClick={() => dismissProvider(entry.key)}
                              disabled={busy !== null}
                              aria-label={`Forget ${entry.provider.name}`}
                            >
                              Forget
                            </Button>
                          </div>
                          {testState?.status === 'failed' ? (
                            <p role="alert" className="mt-1.5 break-words text-xs text-destructive">{testState.error}</p>
                          ) : testState?.status === 'unsupported' ? (
                            <p role="status" className="mt-1.5 break-words text-xs text-muted-foreground">{testState.error}</p>
                          ) : null}
                        </div>
                      );
                    }
                    const localName = 'Local models (Ollama / LM Studio)';
                    const testState = testStates[entry.key];
                    return (
                      <div key={entry.key} data-provider-id={entry.key} className="rounded-lg border bg-muted/30 px-4 py-3">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <ProviderLogo providerId="local" />
                          <span className="flex min-w-0 flex-1 basis-24 items-center gap-1.5 text-sm font-medium">
                            <span className="truncate">{localName}</span>
                            {renderStatusCheck(entry.key, localName)}
                          </span>
                          <span className="flex-none rounded border border-border/60 bg-background/80 px-1.5 py-0.5 text-[10.5px] text-foreground">Connected</span>
                          {entry.testProviderId ? renderTestButton(entry.testProviderId, localName, entry.key) : null}
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-muted-foreground hover:text-destructive"
                            onClick={() => dismissProvider(entry.key)}
                            disabled={busy !== null}
                            aria-label={`Forget ${localName}`}
                          >
                            Forget
                          </Button>
                        </div>
                        {testState?.status === 'failed' ? (
                          <p role="alert" className="mt-1.5 break-words text-xs text-destructive">{testState.error}</p>
                        ) : testState?.status === 'unsupported' ? (
                          <p role="status" className="mt-1.5 break-words text-xs text-muted-foreground">{testState.error}</p>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
                {hostProvidersImportBox}
                {openCodeImportBox}
                {!showOtherProviders ? (
                  <Button
                    type="button"
                    variant="secondary"
                    className="self-start"
                    onClick={() => setShowOtherProviders(true)}
                  >
                    Add other providers
                  </Button>
                ) : (
                  <div className="flex flex-col gap-3 border-t pt-4" data-testid="onboarding-other-providers">
                    <h4 className="text-sm font-semibold text-foreground">Other providers</h4>
                    {orderedOtherCatalog.length > 0 ? searchField : null}
                    {orderedOtherMatches.map((provider) => renderProviderCard(provider))}
                    {extraProviderSections}
                  </div>
                )}
              </>
            );
          }

          const visibleOnboardingProviders = search
            ? matches
            : showMoreProviders
              ? orderedCatalog
              : popularProviders;
          return (
            <>
              {hostProvidersImportBox}
              {openCodeImportBox}
              {catalog.length > 0 ? searchField : null}
              {visibleOnboardingProviders.map((provider) => renderProviderCard(provider))}
              {!search && !showMoreProviders ? (
                <Button
                  type="button"
                  variant="secondary"
                  className="self-start"
                  onClick={() => setShowMoreProviders(true)}
                >
                  More
                </Button>
              ) : null}
              {showMoreProviders || search ? extraProviderSections : null}
            </>
          );
        }

        return (
          <>
            {hostProvidersImportBox}
            {!inventory && catalog.length > 0 ? searchField : null}
            {(inventory ? catalog.filter(provider => provider.credential || provider.envVar || managing === provider.id) : matches).map((provider) => renderProviderCard(provider))}
            {extraProviderSections}
          </>
        );
      })()}

      {inventory ? <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent onCloseAutoFocus={event => {
          if (!focusChosenCredential.current) return;
          focusChosenCredential.current = false;
          event.preventDefault();
          credentialField.current?.focus({ preventScroll: true });
          credentialField.current?.scrollIntoView({ block: 'nearest' });
        }} className="max-h-[85dvh] overflow-y-auto sm:max-w-[560px]">
          <DialogHeader><DialogTitle>Add provider</DialogTitle><DialogDescription>Choose a provider to connect on {endpoints.find(endpoint => endpoint.id === endpointId)?.label}. Adding access never changes the default model by itself.</DialogDescription></DialogHeader>
          <div className="flex flex-col gap-2" data-provider-list="">
            {searchField}
            {matches.map(provider => <Button data-provider-choice="" key={provider.id} variant="outline" className="min-h-11 justify-between bg-muted/30" onClick={() => { focusChosenCredential.current = true; setAdding(false); setManaging(provider.id); }}>
              <span className="flex items-center gap-2.5"><ProviderLogo providerId={provider.id} />{providerDisplayName(provider)}</span><span className="text-xs text-muted-foreground">{provider.credential ? 'Manage saved access' : provider.envVar ? 'Environment Key' : 'Connect'}</span>
            </Button>)}
            <p className="mt-3 text-xs text-muted-foreground">For Ollama or a custom OpenAI-compatible server, use the sections below Your providers.</p>
          </div>
        </DialogContent>
      </Dialog> : null}
      {!onboarding ? <ProviderSharing endpoints={endpoints} instances={instances} onProviderChange={(id, options) => { void notifyChanged(id, options); if (id === endpointId) void load(id); }} /> : null}

      {signIn ? (
        <ProviderSignInDialog
          open
          endpointId={endpointId}
          providerId={signIn.id}
          providerName={signIn.id === 'openai-codex' ? 'OpenAI (ChatGPT Plus/Pro)' : signIn.name}
          onOpenChange={(open) => {
            if (!open) setSignIn(null);
          }}
          onSignedIn={() => {
            const signedIn = signIn;
            clearTestStates([signedIn.id]);
            setEnvFallbackNotices((prev) => {
              if (!(signedIn.id in prev)) return prev;
              const next = { ...prev };
              delete next[signedIn.id];
              return next;
            });
            void load(endpointId).then(() => {
              if (mounted.current && onboarding) {
                void testProvider(signedIn.id, providerDisplayName(signedIn));
              }
            });
            notifyChanged(endpointId);
            void confirmDefault(endpointId, signedIn.name, signedIn.id);
          }}
        />
      ) : null}
    </div>
  );
}
