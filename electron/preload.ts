import { contextBridge, ipcRenderer } from 'electron';
import type { UpdateAction, UpdateSnapshot } from './updates';
import type { EmberSettings, LocalHarnessToken } from './transport';
import type {
  CreateSessionShareInput,
  SessionShareSnapshot,
  UpdateSessionShareInput,
} from './sessionShare';
import type { ContainerProbeResult, ContainerRuntimeKind } from './containerRuntime';
import type {
  ContainerActionKind,
  ContainerActionResult,
  CreateContainerRequest,
  CreateContainerResult,
  RemoveContainerMode,
} from './containerManager';

type ApiResponse = { ok: boolean; status: number; data: unknown };

const ember = {
  // Ember Canary when EMBER_DATA_DIR gives this build its own config root (see main.ts).
  appName: process.env.EMBER_DATA_DIR && process.env.EMBER_DATA_DIR.trim() ? 'Ember Canary' : 'Ember',
  getModelStats: () => ipcRenderer.invoke('ember:models:stats'),
  observeModels: (observations: unknown) => ipcRenderer.invoke('ember:models:observe', observations),
  clearModelStats: () => ipcRenderer.invoke('ember:models:clear'),
  activityList: (query: unknown) => ipcRenderer.invoke('ember:activity:list', query),
  activitySearch: (query: unknown, range: unknown) => ipcRenderer.invoke('ember:activity:search', query, range),
  activityDays: () => ipcRenderer.invoke('ember:activity:days'),
  activityClear: () => ipcRenderer.invoke('ember:activity:clear'),
  // The Dock on macOS, the window (taskbar) icon everywhere else; both go through `setAppIcon`.
  capabilities: {
    dockIcon: process.platform === 'darwin',
    appIcon: true,
    endpointManagement: true,
    desktopUpdates: true,
    sessionSharing: true,
    containerManagement: true,
  },
  listInstances: (refresh = true): Promise<unknown> => ipcRenderer.invoke('ember:instances', refresh),
  getSettings: (): Promise<EmberSettings> => ipcRenderer.invoke('ember:settings:get'),
  suggestWorkspace: (): Promise<string | null> => ipcRenderer.invoke('ember:workspace:suggest'),
  /**
   * The token this app's own harness answers to. `rotate: true` installs a fresh one and restarts the
   * harness; main refuses both on a harness Ember did not start, and refuses everything when the
   * sender is the remotely served page rather than the app's own window.
   */
  testPiEndpoint: (draft: unknown) => ipcRenderer.invoke('ember:pi:test', draft),
  listSshHosts: () => ipcRenderer.invoke('ember:ssh:list-hosts'),
  probeSshHost: (target: string) => ipcRenderer.invoke('ember:ssh:probe', target),
  trustSshHost: (lines: string[]) => ipcRenderer.invoke('ember:ssh:trust-host', lines),
  setupSshKiln: (request: unknown) => ipcRenderer.invoke('ember:ssh:setup', request),
  sshTunnelStatus: () => ipcRenderer.invoke('ember:ssh:tunnel-status'),
  kilnSharing: (action: 'inspect' | 'enable' | 'disable') => ipcRenderer.invoke('ember:kiln:sharing', action),
  kilnSharingDetails: () => ipcRenderer.invoke('ember:kiln:sharing-details'),
  retryLocalHarness: (): Promise<unknown> => ipcRenderer.invoke('ember:local-harness-retry'),
  localHarnessToken: (options?: { rotate?: boolean }): Promise<LocalHarnessToken> =>
    ipcRenderer.invoke('ember:local-harness-token', options ?? {}),
  setSettings: (patch: Partial<EmberSettings>): Promise<EmberSettings> =>
    ipcRenderer.invoke('ember:settings:set', patch),
  openExternal: (target: string): Promise<boolean> => ipcRenderer.invoke('ember:open', { target }),
  appVersion: (): Promise<string> => ipcRenderer.invoke('ember:app-version'),
  getUpdateState: (): Promise<UpdateSnapshot> => ipcRenderer.invoke('ember:updates:state'),
  updateAction: (action: UpdateAction): Promise<UpdateSnapshot> => ipcRenderer.invoke('ember:updates:action', action),
  onUpdateState: (listener: (state: UpdateSnapshot) => void): (() => void) => {
    const handler = (_event: unknown, state: UpdateSnapshot) => listener(state);
    ipcRenderer.on('ember:updates:state', handler);
    return () => ipcRenderer.removeListener('ember:updates:state', handler);
  },
  setAppIcon: (dataUrl: string): Promise<{ ok: boolean; reason?: string }> =>
    ipcRenderer.invoke('ember:app-icon', { dataUrl }),
  /** Carry a pre-IPC icon failure into the same log the handler writes. */
  reportAppIconIssue: (reason: string | null): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('ember:app-icon-report', { reason }),
  /** One formatted line into `ember-compact.log` (see `src/lib/compaction.ts`). */
  reportCompaction: (line: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('ember:compact-log', { line }),
  request: (
    instanceId: string,
    method: string,
    path: string,
    body?: unknown
  ): Promise<ApiResponse> => ipcRenderer.invoke('ember:api', { instanceId, method, path, body }),
  /** Proxied request to a Hearth endpoint (`piEndpoints` in settings). */
  piRequest: <T,>(
    endpointId: string,
    path: string,
    init?: { method?: string; body?: unknown }
  ): Promise<{ ok: boolean; status: number; data: T }> =>
    ipcRenderer.invoke('ember:pi:request', { endpointId, path, method: init?.method, body: init?.body }),
  /** Invalidation hints from the instances' event streams; the renderer refetches over REST. */
  onEvent: (listener: (event: unknown) => void): (() => void) => {
    const handler = (_event: unknown, payload: unknown) => listener(payload);
    ipcRenderer.on('ember:event', handler);
    return () => ipcRenderer.removeListener('ember:event', handler);
  },
  eventStatus: (): Promise<Record<string, boolean>> => ipcRenderer.invoke('ember:events:status'),
  createSessionShare: (input: CreateSessionShareInput): Promise<SessionShareSnapshot> =>
    ipcRenderer.invoke('ember:share:create', input),
  updateSessionShare: (input: UpdateSessionShareInput): Promise<SessionShareSnapshot> =>
    ipcRenderer.invoke('ember:share:update', input),
  stopSessionShare: (shareId: string): Promise<boolean> =>
    ipcRenderer.invoke('ember:share:stop', shareId),
  listSessionShares: (): Promise<SessionShareSnapshot[]> =>
    ipcRenderer.invoke('ember:share:list'),
  onSharesUpdated: (listener: (shares: SessionShareSnapshot[]) => void): (() => void) => {
    const handler = (_event: unknown, shares: SessionShareSnapshot[]) => listener(shares);
    ipcRenderer.on('ember:shares-updated', handler);
    return () => ipcRenderer.removeListener('ember:shares-updated', handler);
  },
  probeContainerRuntimes: (): Promise<ContainerProbeResult> =>
    ipcRenderer.invoke('ember:containers:probe'),
  startContainerRuntime: (runtime: ContainerRuntimeKind): Promise<{ ok: boolean; message: string }> =>
    ipcRenderer.invoke('ember:containers:start-runtime', runtime),
  pickContainerFolder: (): Promise<string | null> =>
    ipcRenderer.invoke('ember:containers:pick-folder'),
  createContainerKiln: (request: CreateContainerRequest): Promise<CreateContainerResult> =>
    ipcRenderer.invoke('ember:containers:create', request),
  containerKilnAction: (endpointId: string, action: ContainerActionKind): Promise<ContainerActionResult> =>
    ipcRenderer.invoke('ember:containers:action', { endpointId, action }),
  removeContainerKiln: (
    endpointId: string,
    mode: RemoveContainerMode
  ): Promise<{ ok: boolean; message: string }> =>
    ipcRenderer.invoke('ember:containers:remove', { endpointId, mode }),
};

contextBridge.exposeInMainWorld('ember', ember);
