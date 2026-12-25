import type { UpdateCheckConsent } from './updateCheckConsent';
import { AVATAR_COLOR_COUNT } from './avatarPalette';

const API_METHODS = new Set(['GET', 'POST', 'PATCH', 'PUT', 'DELETE']);const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const DEFAULT_LOCAL_PORT = 57123;

export type ApiMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

/**
 * The states the bundled harness can be in, mirrored from `localHarness.ts`.
 *
 * Duplicated rather than imported for the same reason the rest of this file is: `tsconfig.json` and
 * `tsconfig.electron.json` have separate roots, so this contract is written twice on purpose.
 */
export type LocalHarnessKind = 'attached' | 'started' | 'restarted' | 'disabled' | 'missing' | 'failed';

/**
 * The local harness's credential, as the Settings screen shows it.
 *
 * `canManage` is the honest half of the answer: only a harness this app started can be given a new
 * token. An attached one (Tinder's service, or a host older than this launch) keeps the token it has,
 * so the screen offers Copy and no Regenerate rather than a button that would break other clients.
 *
 * `token` is absent when there is nothing to show — the harness is off, or the binary never wrote a
 * file. `reason` says which, in a sentence, because "no token" with no explanation is the dead end
 * the copy rules forbid.
 */
export type LocalHarnessToken = {
  ok: boolean;
  canManage: boolean;
  token?: string;
  url?: string;
  reason?: string;
};

const parseHttpUrl = (value: string): URL | null => {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    url.search = '';
    url.hash = '';
    return url;
  } catch {
    return null;
  }
};

export const isLocalHttpUrl = (value: string): boolean => {
  const url = parseHttpUrl(value);
  return Boolean(url && LOCAL_HOSTS.has(url.hostname.toLowerCase()));
};

export const localInstanceUrl = (settings: Record<string, unknown>): string | null => {
  const configuredPort = settings.desktopLocalPort;
  if (configuredPort !== undefined) {
    if (
      typeof configuredPort !== 'number' ||
      !Number.isInteger(configuredPort) ||
      configuredPort < 1 ||
      configuredPort > 65_535
    ) {
      return null;
    }
    return `http://127.0.0.1:${configuredPort}`;
  }
  return typeof settings.desktopLocalClientToken === 'string' && settings.desktopLocalClientToken.trim()
    ? `http://127.0.0.1:${DEFAULT_LOCAL_PORT}`
    : null;
};

export const normalizeApiMethod = (value: unknown): ApiMethod | null => {
  if (typeof value !== 'string') return null;
  const method = value.toUpperCase();
  return API_METHODS.has(method) ? (method as ApiMethod) : null;
};

export const resolveApiUrl = (baseValue: string, apiPath: unknown): string | null => {
  const base = parseHttpUrl(baseValue);
  if (
    !base ||
    typeof apiPath !== 'string' ||
    !/^\/api(?:[/?]|$)/.test(apiPath) ||
    apiPath.startsWith('//') ||
    // eslint-disable-next-line no-control-regex -- rejecting control characters is the point
    /[\\\u0000-\u001f\u007f]/.test(apiPath)
  ) {
    return null;
  }

  const basePath = base.pathname.replace(/\/+$/, '');
  const apiRoot = `${basePath}/api`;
  const resolved = new URL(`${base.origin}${basePath}${apiPath}`);
  if (
    resolved.origin !== base.origin ||
    (resolved.pathname !== apiRoot && !resolved.pathname.startsWith(`${apiRoot}/`))
  ) {
    return null;
  }
  return resolved.toString();
};

/**
 * `/health` sits outside `/api` on OpenCode 2 / OpenChamber 2. Same rules as `resolveApiUrl`
 * (http(s) base, no credentials, same origin, stays under the configured path prefix) — kept
 * separate so the `/api` allowlist for proxied requests never widens.
 */
export const resolveHealthUrl = (baseValue: string): string | null => {
  const base = parseHttpUrl(baseValue);
  if (!base) return null;
  const basePath = base.pathname.replace(/\/+$/, '');
  const resolved = new URL(`${base.origin}${basePath}/health`);
  return resolved.origin === base.origin ? resolved.toString() : null;
};

export const API_TIMEOUT_MS = 20_000;
export const MAX_API_BODY_BYTES = 32 * 1024 * 1024;
export const MAX_API_RESPONSE_BYTES = 32 * 1024 * 1024;

export const readResponseText = async (
  response: Response,
  maxBytes = MAX_API_RESPONSE_BYTES
): Promise<string> => {
  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await response.body?.cancel();
    throw new Error('Response body is too large');
  }
  if (!response.body) return '';

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error('Response body is too large');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, total).toString('utf8');
};

export type ApiTarget = {
  url: string;
  headers?: Record<string, string>;
  label?: string;
};

export type ApiRequestOptions = {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxBodyBytes?: number;
  maxResponseBytes?: number;
};

/**
 * Authenticated OpenChamber REST proxy request. Enforces `redirect: 'error'` so bearer/auth
 * headers never follow HTTP redirects, and reads responses through the 32 MB bounded reader.
 */
export const apiRequest = async (
  target: ApiTarget | null,
  rawMethod: unknown,
  apiPath: unknown,
  requestBody?: unknown,
  options: ApiRequestOptions = {}
): Promise<{ ok: boolean; status: number; data: unknown }> => {
  const label = target?.label ?? 'Instance';
  if (!target) {
    return {
      ok: false,
      status: 0,
      data: { error: `${label} is not connected in OpenChamber — check the instance and retry.`, source: 'ember' },
    };
  }
  const method = normalizeApiMethod(rawMethod);
  const requestUrl = resolveApiUrl(target.url, apiPath);
  if (!method || !requestUrl || (method === 'GET' && requestBody !== undefined)) {
    return { ok: false, status: 400, data: { error: 'Invalid API request' } };
  }
  const timeoutMs = options.timeoutMs ?? API_TIMEOUT_MS;
  const maxBodyBytes = options.maxBodyBytes ?? MAX_API_BODY_BYTES;
  const maxResponseBytes = options.maxResponseBytes ?? MAX_API_RESPONSE_BYTES;
  const send = options.fetchImpl ?? fetch;
  try {
    const body = requestBody === undefined ? undefined : JSON.stringify(requestBody);
    if (body && Buffer.byteLength(body) > maxBodyBytes) {
      return { ok: false, status: 413, data: { error: 'Request body is too large' } };
    }
    const headers = new Headers(target.headers);
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    const response = await send(requestUrl, {
      method,
      headers,
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await readResponseText(response, maxResponseBytes);
    let data: unknown = text;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return { ok: response.ok, status: response.status, data };
  } catch (error) {
    if (error instanceof Error && error.message === 'Response body is too large') {
      return { ok: false, status: 413, data: { error: 'Response body is too large', source: 'ember' } };
    }
    if (error instanceof Error && error.name === 'TimeoutError') {
      const seconds = Math.round(timeoutMs / 1000);
      return {
        ok: false,
        status: 0,
        data: {
          error: `Ember timed out after ${seconds}s waiting for ${label} (Ember → OpenChamber). OpenChamber or its provider may still be working — retry.`,
          source: 'ember',
        },
      };
    }
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      status: 0,
      data: { error: `Could not reach ${label} (Ember → OpenChamber): ${detail}`, source: 'ember' },
    };
  }
};

/** Durable automatic identity; existing assignments never change on a settings patch. */
export type StoredAvatarAssignment = {
  colorIndex: number;
  shapeSeed: string;
};

export type StoredAvatarOverride = {
  /** Frozen draft geometry; explicit choices outrank automatic assignments. */
  shapeSeed?: string;
  style?: BlobStyle;
  colorIndex?: number;
  /** An explicit custom colour, stored as six-digit hex. */
  color?: string;
  shapeName?: string;
};

const UNSAFE_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const parseStringRecord = (value: unknown, limit = 2000): Record<string, string> => {
  if (!value || typeof value !== 'object') return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(
        (entry): entry is [string, string] =>
          !UNSAFE_RECORD_KEYS.has(entry[0]) &&
          entry[0].length > 0 &&
          entry[0].length <= 500 &&
          typeof entry[1] === 'string' &&
          entry[1].length > 0 &&
          entry[1].length <= 500
      )
      .slice(0, limit)
  );
};

/** Bounded, de-duplicated list of short non-empty strings, e.g. workspace session keys. */
export const parseStringArray = (value: unknown, limit = 40, maxLength = 500): string[] => {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.length === 0 || entry.length > maxLength) continue;
    if (seen.has(entry)) continue;
    seen.add(entry);
    out.push(entry);
    if (out.length >= limit) break;
  }
  return out;
};

/** Manual snoozes have no legacy source: missing fields migrate to an empty list. */
export const parseSnoozedSessions = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  return parseStringArray(value.filter((entry): entry is string => {
    if (typeof entry !== 'string' || /\s/.test(entry)) return false;
    if ([...entry].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) return false;
    const parts = entry.split('::');
    return parts.length === 2 && parts.every((part) => part.length > 0);
  }), 10_000);
};

export type SshLifetime = 'service' | 'ephemeral';

export type SshEndpointConfig = {
  /** SSH alias from ~/.ssh/config or user@host. Never starts with '-'. */
  target: string;
  /** Remote loopback port where Kiln listens on 127.0.0.1 (1..65535). */
  remotePort: number;
  /** Persistent user service (default) or ephemeral session tied to the SSH tunnel. */
  lifetime: SshLifetime;
  /** Optional remote Kiln home directory. */
  remoteHome?: string;
  /** Optional remote Tinder binary path. */
  binaryPath?: string;
};

export type ContainerRuntimeKind = 'apple-container' | 'podman' | 'wsl-podman' | 'docker';
export type ContainerPreset = 'developer' | 'minimal';
export type ContainerLifetime = 'persistent' | 'ember';
export type ContainerActionKind = 'start' | 'stop' | 'restart' | 'update';
export type RemoveContainerMode = 'disconnect-only' | 'remove-container' | 'delete-all';

export type ContainerCredentialPassthrough = {
  providers?: boolean;
  gitIdentity?: boolean;
  ghToken?: boolean;
};

export type CreateContainerRequestInput = {
  label: string;
  runtime?: ContainerRuntimeKind;
  preset?: ContainerPreset;
  workspaceHostPath?: string;
  workspaceReadOnly?: boolean;
  cpus?: number;
  memoryMb?: number;
  lifetime?: ContainerLifetime;
  passthrough?: ContainerCredentialPassthrough;
};

export const isContainerRuntimeKind = (value: unknown): value is ContainerRuntimeKind =>
  value === 'apple-container' || value === 'podman' || value === 'wsl-podman' || value === 'docker';

export const isContainerActionKind = (value: unknown): value is ContainerActionKind =>
  value === 'start' || value === 'stop' || value === 'restart' || value === 'update';

export const isRemoveContainerMode = (value: unknown): value is RemoveContainerMode =>
  value === 'disconnect-only' || value === 'remove-container' || value === 'delete-all';

const CONTAINER_NAME_RE = /^ember-kiln-[a-z0-9][a-z0-9-]{0,39}$/;
const CONTAINER_DATA_VOLUME_RE = /^ember-kiln-[a-z0-9][a-z0-9-]{0,39}-data$/;
const CONTAINER_WORKSPACE_VOLUME_RE = /^ember-kiln-[a-z0-9][a-z0-9-]{0,39}-workspace$/;
const CONTAINER_IMAGE_RE = /^[a-z0-9][a-z0-9._/:@-]{0,199}$/i;

export const parseContainerWorkspaceHostPath = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 500) return undefined;
  if (trimmed.startsWith('-') || /[\r\n\0,]/.test(trimmed)) return undefined;
  if (trimmed.startsWith('/')) {
    return trimmed.includes(':') ? undefined : trimmed;
  }
  if (/^[A-Za-z]:[\\/]/.test(trimmed)) {
    return trimmed.slice(2).includes(':') ? undefined : trimmed;
  }
  return undefined;
};

export const parseCreateContainerRequest = (
  raw: unknown
): { ok: true; request: CreateContainerRequestInput } | { ok: false; message: string } => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, message: 'Invalid container request.' };
  }
  const input = raw as Record<string, unknown>;
  if (typeof input.label !== 'string') {
    return { ok: false, message: 'Give your container a name before creating it.' };
  }
  const label = input.label.trim();
  if (!label || label.length > 60 || /[\r\n\0]/.test(label)) {
    return { ok: false, message: 'Enter a valid container name (1–60 characters).' };
  }

  let runtime: ContainerRuntimeKind | undefined;
  if (input.runtime !== undefined) {
    if (!isContainerRuntimeKind(input.runtime)) {
      return { ok: false, message: 'Choose a supported container runtime.' };
    }
    runtime = input.runtime;
  }

  let preset: ContainerPreset | undefined;
  if (input.preset !== undefined) {
    if (input.preset !== 'developer' && input.preset !== 'minimal') {
      return { ok: false, message: 'Choose a valid container preset.' };
    }
    preset = input.preset;
  }

  let lifetime: ContainerLifetime | undefined;
  if (input.lifetime !== undefined) {
    if (input.lifetime !== 'persistent' && input.lifetime !== 'ember') {
      return { ok: false, message: 'Choose a valid container lifetime.' };
    }
    lifetime = input.lifetime;
  }

  let workspaceHostPath: string | undefined;
  if (input.workspaceHostPath !== undefined && input.workspaceHostPath !== '') {
    const parsedPath = parseContainerWorkspaceHostPath(input.workspaceHostPath);
    if (!parsedPath) {
      return {
        ok: false,
        message: 'Choose an absolute host folder path without colons, commas, or line breaks.',
      };
    }
    workspaceHostPath = parsedPath;
  }

  let workspaceReadOnly: boolean | undefined;
  if (input.workspaceReadOnly !== undefined) {
    if (typeof input.workspaceReadOnly !== 'boolean') {
      return { ok: false, message: 'Invalid read-only workspace option.' };
    }
    if (workspaceHostPath && input.workspaceReadOnly) {
      workspaceReadOnly = true;
    }
  }

  let cpus: number | undefined;
  if (input.cpus !== undefined) {
    if (typeof input.cpus !== 'number' || !Number.isInteger(input.cpus) || input.cpus < 1 || input.cpus > 32) {
      return { ok: false, message: 'CPUs must be a whole number between 1 and 32.' };
    }
    cpus = input.cpus;
  }

  let memoryMb: number | undefined;
  if (input.memoryMb !== undefined) {
    if (
      typeof input.memoryMb !== 'number' ||
      !Number.isInteger(input.memoryMb) ||
      input.memoryMb < 512 ||
      input.memoryMb > 65_536
    ) {
      return { ok: false, message: 'Memory must be between 512 MB and 65536 MB.' };
    }
    memoryMb = input.memoryMb;
  }

  // Fail closed when passthrough is omitted or malformed: credentials are never copied implicitly.
  let passthrough: ContainerCredentialPassthrough = {
    providers: false,
    gitIdentity: false,
    ghToken: false,
  };
  if (input.passthrough !== undefined) {
    if (!input.passthrough || typeof input.passthrough !== 'object' || Array.isArray(input.passthrough)) {
      return { ok: false, message: 'Invalid credential passthrough configuration.' };
    }
    const rawPass = input.passthrough as Record<string, unknown>;
    for (const key of ['providers', 'gitIdentity', 'ghToken'] as const) {
      if (rawPass[key] !== undefined && typeof rawPass[key] !== 'boolean') {
        return { ok: false, message: 'Invalid credential passthrough option.' };
      }
    }
    passthrough = {
      providers: rawPass.providers === true,
      gitIdentity: rawPass.gitIdentity === true,
      ghToken: rawPass.ghToken === true,
    };
  }

  return {
    ok: true,
    request: {
      label,
      ...(runtime !== undefined ? { runtime } : {}),
      ...(preset !== undefined ? { preset } : {}),
      ...(workspaceHostPath !== undefined ? { workspaceHostPath } : {}),
      ...(workspaceReadOnly !== undefined ? { workspaceReadOnly } : {}),
      ...(cpus !== undefined ? { cpus } : {}),
      ...(memoryMb !== undefined ? { memoryMb } : {}),
      ...(lifetime !== undefined ? { lifetime } : {}),
      passthrough,
    },
  };
};

export type ContainerEndpointConfig = {
  runtime: ContainerRuntimeKind;
  containerName: string;
  image: string;
  preset: ContainerPreset;
  hostPort: number;
  dataVolume: string;
  workspaceVolume?: string;
  workspaceHostPath?: string;
  workspaceReadOnly?: boolean;
  cpus: number;
  memoryMb: number;
  lifetime: ContainerLifetime;
  kilnVersion?: string;
  passthrough?: ContainerCredentialPassthrough;
};

export type PiEndpoint = {
  id: string;
  label: string;
  url: string;
  token: string;
  access?: { clientId: string; clientSecret: string };
  hasAccessSecret?: boolean;
  /** Present when Ember reaches this Kiln through a managed loopback SSH tunnel. */
  ssh?: SshEndpointConfig;
  /** Present when Ember created and manages this Kiln inside a local container. */
  container?: ContainerEndpointConfig;
};

const parseSshEndpointConfig = (raw: unknown): SshEndpointConfig | undefined => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const entry = raw as Record<string, unknown>;
  const target = typeof entry.target === 'string' ? entry.target.trim() : '';
  if (
    !target ||
    target.length > 255 ||
    target.startsWith('-') ||
    /[\s\r\n\0'"`$|;&<>()\\]/.test(target) ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._:@[\]-]{0,254}$/.test(target)
  ) {
    return undefined;
  }
  const remotePort = Number(entry.remotePort);
  if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) return undefined;
  const lifetime: SshLifetime = entry.lifetime === 'ephemeral' ? 'ephemeral' : 'service';
  const cleanOptPath = (val: unknown): string | undefined => {
    if (typeof val !== 'string') return undefined;
    const trimmed = val.trim();
    if (!trimmed || trimmed.length > 400 || /[\r\n\0]/.test(trimmed)) return undefined;
    return trimmed;
  };
  const remoteHome = cleanOptPath(entry.remoteHome);
  const binaryPath = cleanOptPath(entry.binaryPath);
  return {
    target,
    remotePort,
    lifetime,
    ...(remoteHome ? { remoteHome } : {}),
    ...(binaryPath ? { binaryPath } : {}),
  };
};

export const parseContainerEndpointConfig = (raw: unknown): ContainerEndpointConfig | undefined => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const entry = raw as Record<string, unknown>;
  if (!isContainerRuntimeKind(entry.runtime)) return undefined;
  const runtime = entry.runtime;
  const containerName = typeof entry.containerName === 'string' ? entry.containerName.trim() : '';
  if (!CONTAINER_NAME_RE.test(containerName)) return undefined;
  const image = typeof entry.image === 'string' ? entry.image.trim() : '';
  if (!image || image.startsWith('-') || !CONTAINER_IMAGE_RE.test(image)) return undefined;
  if (
    typeof entry.hostPort !== 'number' ||
    !Number.isInteger(entry.hostPort) ||
    entry.hostPort < 1024 ||
    entry.hostPort > 65535
  ) {
    return undefined;
  }
  const hostPort = entry.hostPort;
  const dataVolume = typeof entry.dataVolume === 'string' ? entry.dataVolume.trim() : '';
  if (!CONTAINER_DATA_VOLUME_RE.test(dataVolume) || dataVolume !== `${containerName}-data`) {
    return undefined;
  }
  const preset: ContainerPreset = entry.preset === 'minimal' ? 'minimal' : 'developer';
  const lifetime: ContainerLifetime = entry.lifetime === 'ember' ? 'ember' : 'persistent';
  const cpus =
    typeof entry.cpus === 'number' && Number.isInteger(entry.cpus) && entry.cpus >= 1 && entry.cpus <= 32
      ? entry.cpus
      : 2;
  const memoryMb =
    typeof entry.memoryMb === 'number' &&
    Number.isInteger(entry.memoryMb) &&
    entry.memoryMb >= 512 &&
    entry.memoryMb <= 65536
      ? entry.memoryMb
      : 2048;
  const cleanOpt = (val: unknown, maxLen = 400): string | undefined => {
    if (typeof val !== 'string') return undefined;
    const trimmed = val.trim();
    if (!trimmed || trimmed.length > maxLen || /[\r\n\0]/.test(trimmed)) return undefined;
    return trimmed;
  };
  const workspaceHostPath = parseContainerWorkspaceHostPath(entry.workspaceHostPath);
  const rawWorkspaceVolume = typeof entry.workspaceVolume === 'string' ? entry.workspaceVolume.trim() : '';
  const workspaceVolume =
    !workspaceHostPath && CONTAINER_WORKSPACE_VOLUME_RE.test(rawWorkspaceVolume)
      ? rawWorkspaceVolume
      : undefined;
  const kilnVersion = cleanOpt(entry.kilnVersion, 80);
  const rawPass =
    entry.passthrough && typeof entry.passthrough === 'object' && !Array.isArray(entry.passthrough)
      ? (entry.passthrough as Record<string, unknown>)
      : null;
  const parsedPassthrough: ContainerCredentialPassthrough | undefined = rawPass
    ? {
        ...(typeof rawPass.providers === 'boolean' ? { providers: rawPass.providers } : {}),
        ...(typeof rawPass.gitIdentity === 'boolean' ? { gitIdentity: rawPass.gitIdentity } : {}),
        ...(typeof rawPass.ghToken === 'boolean' ? { ghToken: rawPass.ghToken } : {}),
      }
    : undefined;
  const passthrough =
    parsedPassthrough && Object.keys(parsedPassthrough).length > 0 ? parsedPassthrough : undefined;
  return {
    runtime,
    containerName,
    image,
    preset,
    hostPort,
    dataVolume,
    ...(workspaceVolume ? { workspaceVolume } : {}),
    ...(workspaceHostPath ? { workspaceHostPath } : {}),
    ...(workspaceHostPath && entry.workspaceReadOnly === true ? { workspaceReadOnly: true } : {}),
    cpus,
    memoryMb,
    lifetime,
    ...(kilnVersion ? { kilnVersion } : {}),
    ...(passthrough ? { passthrough } : {}),
  };
};

/** Trusted Hearth endpoints: ids unique and namespaced with `pi:`, URLs http(s), tokens bounded. */
export const parsePiEndpoints = (value: unknown, limit = 20): PiEndpoint[] => {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  /**
   * One Hearth, one endpoint. Two entries for the same address are the same host, whatever they are
   * called: a settings file migrated from before ids were namespaced, or a machine saved once under
   * its tailnet name and once under `127.0.0.1`. Keeping both doubles the mount set on the host
   * (every stream is a mount, so every open conversation is held twice), and a third entry triples
   * it — which is how one client came to hold ~4600 connections on a host it was meant to watch 64
   * conversations of. The first entry wins, since it is the one whose label and token the reader
   * has been looking at.
   */
  const seenHosts = new Set<string>();
  const out: PiEndpoint[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const raw = entry as Record<string, unknown>;
    const rawId = parseStringArray([raw.id], 1, 200)[0];
    // Hearth ids are namespaced so they can never collide with an OpenChamber instance id
    // (`local`, `ssh-…`, relay URLs). Older settings without the prefix are migrated here.
    const id = rawId ? (rawId.startsWith('pi:') ? rawId : `pi:${rawId}`) : undefined;
    const label = parseStringArray([raw.label], 1, 200)[0] ?? id;
    const url = parseHttpUrl(typeof raw.url === 'string' ? raw.url : '')?.toString();
    const token = typeof raw.token === 'string' && raw.token.length > 0 && raw.token.length <= 4096 && !/[\r\n]/.test(raw.token) ? raw.token : undefined;
    if (!id || id === 'pi:' || seen.has(id) || !url || !token) continue;
    const host = url.toString();
    if (seenHosts.has(host)) continue;
    seen.add(id);
    seenHosts.add(host);
    const rawAccess = raw.access && typeof raw.access === 'object' ? raw.access as Record<string, unknown> : null;
    const access = rawAccess && typeof rawAccess.clientId === 'string' && typeof rawAccess.clientSecret === 'string' &&
      rawAccess.clientId.length <= 4096 && rawAccess.clientSecret.length <= 4096 &&
      !/[\r\n]/.test(rawAccess.clientId + rawAccess.clientSecret)
      ? { clientId: rawAccess.clientId, clientSecret: rawAccess.clientSecret } : undefined;
    const ssh = parseSshEndpointConfig(raw.ssh);
    const container = parseContainerEndpointConfig(raw.container);
    out.push({
      id,
      label,
      url,
      token,
      ...(access ? { access } : {}),
      ...((raw.hasAccessSecret === true || (raw.access !== undefined && !access)) ? { hasAccessSecret: true } : {}),
      ...(ssh ? { ssh } : {}),
      ...(container ? { container } : {}),
    });
    if (out.length >= limit) break;
  }
  return out;
};

const DEFAULT_LOCAL_HARNESS_URL = 'http://127.0.0.1:3002/';

/**
 * Candidate paths for a local harness token (`~/.ember/ember.token`, `~/.hearth/hearth.token`,
 * or overridden by `EMBER_HOME` / `HEARTH_HOME`), in priority order.
 */
export const localHarnessTokenPaths = (
  homedir: string,
  env: Readonly<Record<string, string | undefined>> = {}
): string[] => {
  const emberHome = env.EMBER_HOME?.trim();
  const hearthHome = env.HEARTH_HOME?.trim();
  const paths: string[] = [];
  if (emberHome) {
    paths.push(`${emberHome.replace(/[\\/]+$/, '')}/ember.token`);
    paths.push(`${emberHome.replace(/[\\/]+$/, '')}/hearth.token`);
  }
  if (hearthHome) {
    paths.push(`${hearthHome.replace(/[\\/]+$/, '')}/hearth.token`);
    paths.push(`${hearthHome.replace(/[\\/]+$/, '')}/ember.token`);
  }
  const base = homedir.replace(/[\\/]+$/, '');
  paths.push(`${base}/.ember/ember.token`);
  paths.push(`${base}/.hearth/hearth.token`);
  return [...new Set(paths)];
};

/**
 * Discover a local Ember Harness / Hearth endpoint at `http://127.0.0.1:3002` when a local
 * token file exists. Used to auto-seed `piEndpoints` on first run when none are configured.
 */
export const discoverLocalPiEndpoint = (
  readTokenFile: (filePath: string) => string | undefined,
  homedir: string,
  env: Readonly<Record<string, string | undefined>> = {}
): PiEndpoint | null => {
  for (const candidate of localHarnessTokenPaths(homedir, env)) {
    const raw = readTokenFile(candidate);
    const token = typeof raw === 'string' ? raw.trim() : '';
    if (token.length > 0 && token.length <= 4096) {
      return {
        id: 'pi:local',
        label: 'Local',
        url: DEFAULT_LOCAL_HARNESS_URL,
        token,
      };
    }
  }
  return null;
};

export const parseColorAssignments = (value: unknown, colorCount = AVATAR_COLOR_COUNT): Record<string, number> => {
  if (!value || typeof value !== 'object') return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(
        (entry): entry is [string, number] =>
          !UNSAFE_RECORD_KEYS.has(entry[0]) &&
          entry[0].length > 0 &&
          entry[0].length <= 500 &&
          Number.isInteger(entry[1]) &&
          Number(entry[1]) >= 0 &&
          Number(entry[1]) < colorCount
      )
      .slice(0, 4000)
  );
};

export type StoredQuoteLink = {
  id: string;
  source: { sessionKey: string; spans: Array<{ messageId: string; partId: string; start: number; end: number; quote: string; text: string }>; quote: string };
  destination: { kind: 'message' | 'queue' | 'note'; sessionKey: string; id: string };
};

export type StoredSessionNote = {
  id: string;
  text: string;
  quoteLinkId?: string;
  /**
   * The model this note sends with, when one was chosen on the note itself (a `provider/model` key,
   * or `default` for "leave the choice to the host"). Absent means "the composer's model at send
   * time" — the behaviour notes had before they could carry one.
   */
  modelId?: string;
  /** Reasoning level stored beside `modelId`. Dropped when it is empty or the model sentinel. */
  variant?: string;
};

const MAX_SESSION_NOTES = 100;
const MAX_QUOTE_LINKS = 5000;
const MAX_QUOTE_LINKS_SIZE = 2_000_000;

const nonNegativeIntDigits = (value: number): number =>
  value < 10 ? 1 : value < 100 ? 2 : value < 1000 ? 3 : value < 10_000 ? 4 : 5;

/**
 * Deterministic serialized-size estimate over `link`'s validated fields, avoiding up to 5,000
 * synchronous `JSON.stringify(link)` allocations on settings reads and saves.
 */
export const quoteLinkSerializedSize = (link: StoredQuoteLink): number => {
  let total =
    108 +
    link.id.length +
    link.source.sessionKey.length +
    link.source.quote.length +
    link.destination.kind.length +
    link.destination.sessionKey.length +
    link.destination.id.length;
  const spans = link.source.spans;
  for (let index = 0; index < spans.length; index += 1) {
    const span = spans[index];
    if (index > 0) total += 1;
    total +=
      65 +
      span.messageId.length +
      span.partId.length +
      span.quote.length +
      span.text.length +
      nonNegativeIntDigits(span.start) +
      nonNegativeIntDigits(span.end);
  }
  return total;
};

const toStoredQuoteLink = (raw: unknown, seenIds?: ReadonlySet<string>): StoredQuoteLink | null => {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.id !== 'string' || seenIds?.has(value.id) || !/^[a-z0-9_-]{1,120}$/i.test(value.id)) return null;
  const source = value.source && typeof value.source === 'object' ? value.source as Record<string, unknown> : null;
  const destination = value.destination && typeof value.destination === 'object' ? value.destination as Record<string, unknown> : null;
  if (!source || !destination || typeof source.sessionKey !== 'string' || !source.sessionKey || source.sessionKey.length > 500 || typeof source.quote !== 'string' || !source.quote.trim() || source.quote.length > 4000) return null;
  const kind = destination.kind;
  if (kind !== 'message' && kind !== 'queue' && kind !== 'note') return null;
  if (typeof destination.sessionKey !== 'string' || !destination.sessionKey || destination.sessionKey.length > 500 || typeof destination.id !== 'string' || !destination.id || destination.id.length > 500 || !Array.isArray(source.spans) || source.spans.length < 1 || source.spans.length > 20) return null;
  const spans: StoredQuoteLink['source']['spans'] = [];
  for (let index = 0; index < source.spans.length; index += 1) {
    const rawSpan = source.spans[index];
    if (!rawSpan || typeof rawSpan !== 'object') return null;
    const span = rawSpan as Record<string, unknown>;
    const start = Number(span.start);
    const end = Number(span.end);
    if (typeof span.messageId !== 'string' || !span.messageId || span.messageId.length > 500 || typeof span.partId !== 'string' || !span.partId || span.partId.length > 500 || typeof span.quote !== 'string' || !span.quote || span.quote.length > 4000 || typeof span.text !== 'string' || span.text.length > 20000 || !Number.isInteger(span.start) || !Number.isInteger(span.end) || start < 0 || end <= start || end > span.text.length || span.text.slice(start, end) !== span.quote) return null;
    spans.push({ messageId: span.messageId, partId: span.partId, quote: span.quote, text: span.text, start, end });
  }
  return { id: value.id, source: { sessionKey: source.sessionKey, spans, quote: source.quote }, destination: { kind, sessionKey: destination.sessionKey, id: destination.id } };
};

export const parseQuoteLinks = (value: unknown): StoredQuoteLink[] => {
  if (!Array.isArray(value) || value.length === 0) return [];
  const ids = new Set<string>();
  const kept: StoredQuoteLink[] = [];
  const minIndex = Math.max(0, value.length - MAX_QUOTE_LINKS);
  let size = 0;
  for (let index = value.length - 1; index >= minIndex; index -= 1) {
    const link = toStoredQuoteLink(value[index], ids);
    if (!link) continue;
    size += quoteLinkSerializedSize(link);
    if (size > MAX_QUOTE_LINKS_SIZE) break;
    ids.add(link.id);
    kept.push(link);
  }
  return kept.reverse();
};

const toStoredSessionNote = (value: unknown, fallbackId: string): StoredSessionNote | null => {
  if (typeof value === 'string') {
    return value.trim() && value.length <= 20_000 ? { id: fallbackId, text: value } : null;
  }
  if (!value || typeof value !== 'object') return null;
  const entry = value as Record<string, unknown>;
  const text = typeof entry.text === 'string' ? entry.text : '';
  if (!text.trim() || text.length > 20_000) return null;
  const id = typeof entry.id === 'string' && /^[a-z0-9_-]{1,120}$/i.test(entry.id)
    ? entry.id
    : fallbackId;
  // A note's model survives the settings boundary too: it is the reason the note exists in the
  // form it does, and dropping it here made an edited note come back on the composer's model after
  // a restart. `default` is not a model choice, so it is stored as absence.
  const modelId = typeof entry.modelId === 'string' && entry.modelId.trim() && entry.modelId.length <= 200 && entry.modelId !== 'default'
    ? entry.modelId.trim()
    : undefined;
  const variant = modelId && typeof entry.variant === 'string' && entry.variant.trim() && entry.variant.trim().length <= 40 && entry.variant !== 'default'
    ? entry.variant.trim()
    : undefined;
  const quoteLinkId = typeof entry.quoteLinkId === 'string' && /^[a-z0-9_-]{1,120}$/i.test(entry.quoteLinkId) ? entry.quoteLinkId : undefined;
  return { id, text, ...(modelId ? { modelId } : {}), ...(variant ? { variant } : {}), ...(quoteLinkId ? { quoteLinkId } : {}) };
};

/**
 * One session's read mark. The ordinal is the only thing that matters; `ids` are the out-of-order
 * marks kept until the run closes, and `readAt` is the fallback for wires without ordinals.
 */
export type StoredReadMark = {
  through: number;
  /** Explicit Undo exceptions; never cleared by ordinary watermark advancement. */
  unreadOrdinals?: number[];
  unreadMessageIds?: string[];
  ids?: number[];
  readAt?: number;
  comments?: number;
  /** Legacy notification preference, migrated into mutedSessions. */
  quiet?: boolean;
};

const MAX_READ_MARKS = 2000;
const MAX_OUT_OF_ORDER = 200;
const MAX_UNREAD_EXCEPTIONS = 2000;

const toOrdinal = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

export const parseReadMarks = (value: unknown): Record<string, StoredReadMark> => {
  if (!value || typeof value !== 'object') return {};
  const marks: Record<string, StoredReadMark> = {};
  Object.entries(value as Record<string, unknown>)
    .filter(([key]) => !UNSAFE_RECORD_KEYS.has(key) && key.length > 0 && key.length <= 500)
    .slice(-MAX_READ_MARKS)
    .forEach(([key, raw]) => {
      if (!raw || typeof raw !== 'object') return;
      const entry = raw as Record<string, unknown>;
      const through = toOrdinal(entry.through) ?? 0;
      const ids = Array.isArray(entry.ids)
        ? [...new Set(entry.ids.map(toOrdinal))]
            .filter((id): id is number => id !== null && id > through)
            .sort((a, b) => a - b)
            .slice(-MAX_OUT_OF_ORDER)
        : [];
      // The writer refuses new exceptions at the cap rather than discarding earlier unread choices.
      const unreadOrdinals = Array.isArray(entry.unreadOrdinals)
        ? [...new Set(entry.unreadOrdinals.map(toOrdinal))].filter((id): id is number => id !== null && id > 0).sort((a, b) => a - b).slice(0, MAX_UNREAD_EXCEPTIONS)
        : [];
      const unreadMessageIds = Array.isArray(entry.unreadMessageIds)
        ? [...new Set(entry.unreadMessageIds.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 500))].slice(0, MAX_UNREAD_EXCEPTIONS)
        : [];
      const readAt = toOrdinal(entry.readAt);
      const comments = toOrdinal(entry.comments);
      // A standing policy, not a mark: it has to survive the round trip or the toggle snaps back.
      const quiet = entry.quiet === true;
      // A mark that says nothing is not worth a key — but a quiet session with no read history is
      // a real choice, and dropping it would silently turn notifications back on.
      if (through === 0 && ids.length === 0 && !readAt && !comments && !quiet && !unreadOrdinals.length && !unreadMessageIds.length) return;
      marks[key] = {
        through,
        ...(ids.length ? { ids } : {}),
        ...(unreadOrdinals.length ? { unreadOrdinals } : {}),
        ...(unreadMessageIds.length ? { unreadMessageIds } : {}),
        ...(readAt ? { readAt } : {}),
        ...(comments ? { comments } : {}),
        ...(quiet ? { quiet: true } : {}),
      };
    });
  return marks;
};

/** Notes saved per session; a lone string (or legacy single-note map) becomes one entry. */
export const parseSessionNotes = (value: unknown): Record<string, StoredSessionNote[]> => {
  if (!value || typeof value !== 'object') return {};
  const notes: Record<string, StoredSessionNote[]> = {};
  Object.entries(value as Record<string, unknown>)
    .filter(([key]) => !UNSAFE_RECORD_KEYS.has(key) && key.length > 0 && key.length <= 500)
    .slice(0, 2000)
    .forEach(([key, raw]) => {
      const parsed = (Array.isArray(raw) ? raw : [raw])
        .slice(0, MAX_SESSION_NOTES)
        .map((entry, index) => toStoredSessionNote(entry, index === 0 ? 'legacy' : `legacy-${index}`))
        .filter((entry): entry is StoredSessionNote => Boolean(entry));
      if (parsed.length) notes[key] = parsed;
    });
  return notes;
};

export type StoredComposerDraft = {
  text: string;
  modelId?: string;
  variant?: string;
  mode?: string;
  updatedAt: number;
};

export const parseComposerDrafts = (value: unknown): Record<string, StoredComposerDraft> => {
  if (!value || typeof value !== 'object') return {};
  const drafts: Record<string, StoredComposerDraft> = {};
  Object.entries(value as Record<string, unknown>)
    .filter(([key]) => !UNSAFE_RECORD_KEYS.has(key) && key.length > 0 && key.length <= 500)
    .slice(-50)
    .forEach(([key, raw]) => {
      if (!raw || typeof raw !== 'object') return;
      const entry = raw as Record<string, unknown>;
      const text = typeof entry.text === 'string' ? entry.text : '';
      const modelId = typeof entry.modelId === 'string' && entry.modelId.length <= 300 ? entry.modelId : undefined;
      const variant = typeof entry.variant === 'string' && entry.variant.length <= 100 ? entry.variant : undefined;
      const mode = typeof entry.mode === 'string' && entry.mode.length <= 100 ? entry.mode : undefined;
      if ((!text.trim() && !modelId && !variant && !mode) || text.length > 200_000) return;
      const draft: StoredComposerDraft = {
        text,
        updatedAt: typeof entry.updatedAt === 'number' && entry.updatedAt > 0 ? entry.updatedAt : Date.now(),
      };
      if (modelId) draft.modelId = modelId;
      if (variant) draft.variant = variant;
      if (mode) draft.mode = mode;
      drafts[key] = draft;
    });
  return drafts;
};

/**
 * An explicit policy, including an empty one, wins over legacy automatic-read flags.
 * Unlike the open-workspace list, this retains hidden/offline chats too: a count cap silently
 * turns notifications back on for later entries. Individual keys remain length-validated.
 */
export const parseMutedSessions = (value: unknown, legacyMarks: unknown): string[] =>
  Array.isArray(value)
    ? parseStringArray(value, Number.POSITIVE_INFINITY)
    : Object.entries(parseReadMarks(legacyMarks)).filter(([, mark]) => mark.quiet).map(([key]) => key);

/** No count cap: dropping an archived chat's identity would recolour it on restore. */
export const parseAvatarAssignments = (value: unknown): Record<string, StoredAvatarAssignment> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).flatMap(([key, raw]) => {
    if (UNSAFE_RECORD_KEYS.has(key) || !key.length || key.length > 500 ||
        !raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
    const entry = raw as Record<string, unknown>;
    if (typeof entry.colorIndex !== 'number' || !Number.isInteger(entry.colorIndex) ||
        entry.colorIndex < 0 || entry.colorIndex >= AVATAR_COLOR_COUNT ||
        typeof entry.shapeSeed !== 'string' || !entry.shapeSeed.trim() || entry.shapeSeed.length > 500) return [];
    return [[key, { colorIndex: entry.colorIndex, shapeSeed: entry.shapeSeed }]];
  }));
};

/** Run inside main's serialized settings write: the first saved identity wins. */
export const mergeAvatarAssignments = (stored: unknown, incoming: unknown): Record<string, StoredAvatarAssignment> => ({
  ...parseAvatarAssignments(incoming),
  ...parseAvatarAssignments(stored),
});

export const parseAvatarOverrides = (value: unknown): Record<string, StoredAvatarOverride> => {
  if (!value || typeof value !== 'object') return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(
        ([key, raw]) =>
          !UNSAFE_RECORD_KEYS.has(key) &&
          key.length > 0 &&
          key.length <= 500 &&
          raw &&
          typeof raw === 'object'
      )
      .slice(0, 2000)
      .map(([key, raw]) => {
        const entry = raw as Record<string, unknown>;
        const style = isBlobStyle(entry.style) ? entry.style : undefined;
        const shapeSeed = typeof entry.shapeSeed === 'string' && entry.shapeSeed.trim().length > 0 && entry.shapeSeed.length <= 200
          ? entry.shapeSeed : undefined;
        const colorIndex = Number.isInteger(entry.colorIndex) && Number(entry.colorIndex) >= 0 && Number(entry.colorIndex) < AVATAR_COLOR_COUNT
          ? Number(entry.colorIndex)
          : undefined;
        const shapeName = typeof entry.shapeName === 'string' && /^[a-z0-9-]{1,80}$/i.test(entry.shapeName)
          ? entry.shapeName
          : undefined;
        const color = typeof entry.color === 'string' && /^#[0-9a-f]{6}$/i.test(entry.color) ? entry.color.toLowerCase() : undefined;
        // Optional traits must stay absent. Explicit undefined properties survive IPC and can
        // otherwise erase a broader scope's colour/shape in the renderer.
        return [key, {
          ...(style !== undefined ? { style } : {}),
          ...(shapeSeed !== undefined ? { shapeSeed } : {}),
          ...(colorIndex !== undefined ? { colorIndex } : {}),
          ...(color !== undefined ? { color } : {}),
          ...(shapeName !== undefined ? { shapeName } : {}),
        }] as const;
      })
      .filter(([, entry]) => entry.shapeSeed !== undefined || entry.style !== undefined || entry.colorIndex !== undefined || entry.color !== undefined || entry.shapeName !== undefined)
  );
};

/*
 * Settings contract shared by the main process and the preload bridge. The renderer has its
 * own copy in src/types.ts on purpose: main parses persisted JSON into these trusted shapes,
 * and the two tsconfigs have separate roots, so they can't import each other.
 */
export type BlobSize = 'standard' | 'large' | 'extra-large';

export type BlobStyle = 'buddy' | 'crystal' | 'mosaic' | 'lava' | 'scribble';

export const BLOB_STYLES: BlobStyle[] = ['buddy', 'crystal', 'mosaic', 'lava', 'scribble'];
export const isBlobStyle = (value: unknown): value is BlobStyle =>
  typeof value === 'string' && (BLOB_STYLES as string[]).includes(value);

export const isBlobSize = (value: unknown): value is BlobSize =>
  value === 'standard' || value === 'large' || value === 'extra-large';

export const isConversationFontSize = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 12 && value <= 20;

/** The named sizes the interface, chat and composer settings offer. */
export type TextSize = 'small' | 'medium' | 'large';

const TEXT_SIZES: TextSize[] = ['small', 'medium', 'large'];
export const isTextSize = (value: unknown): value is TextSize =>
  typeof value === 'string' && (TEXT_SIZES as string[]).includes(value);

export const migrateBlobStyle = (value: unknown): BlobStyle | undefined =>
  value === 'pip' ? 'mosaic' : isBlobStyle(value) ? value : undefined;

export type ReasoningDisplay = 'expanded' | 'collapsed' | 'hidden';

const REASONING_DISPLAYS: ReasoningDisplay[] = ['expanded', 'collapsed', 'hidden'];
export const isReasoningDisplay = (value: unknown): value is ReasoningDisplay =>
  typeof value === 'string' && (REASONING_DISPLAYS as string[]).includes(value);

/** Optional concrete worker choices, independent for each role and host. */
export type DelegatorModels = {
  harder?: { providerID: string; modelID: string };
  easier?: { providerID: string; modelID: string };
};

export type InstanceDefaults = {
  /** User-chosen parent folder for discovering projects on this instance. */
  workspaceDirectory?: string;
  directory?: string;
  agent?: string;
  model?: { providerID: string; modelID: string; variant?: string };
  variant?: string;
  bypass?: boolean;
  markerColor?: number;
  /**
   * Preferred provider for new agents on this instance, used only when no `model` is pinned.
   * It has to be listed here or `parseInstanceDefaults` drops it: that function is the only
   * path from the settings file to the renderer, and it rebuilds each entry field by field.
   */
  preferredProvider?: string;
};

/** Shared by disk reads, desktop writes and authenticated remote settings writes. */
export const parseDelegatorModels = (value: unknown): Record<string, DelegatorModels> => {
  const result: Record<string, DelegatorModels> = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
  const identity = (value: unknown, limit: number): value is string =>
    typeof value === 'string' && value.length > 0 && value.length <= limit &&
    value.trim() === value && value !== 'default' &&
    Array.from(value).every((character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127);
  Object.entries(value)
    .filter(([key]) => key.trim().length > 0 && key.length <= 500 && !UNSAFE_RECORD_KEYS.has(key))
    .slice(0, 2000)
    .forEach(([key, raw]) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
      const entry: DelegatorModels = {};
      for (const role of ['harder', 'easier'] as const) {
        if (!Object.hasOwn(raw, role)) continue;
        const model = (raw as Record<string, unknown>)[role];
        if (!model || typeof model !== 'object' || Array.isArray(model)) continue;
        const { providerID, modelID } = model as Record<string, unknown>;
        if (Object.hasOwn(model, 'providerID') && Object.hasOwn(model, 'modelID') &&
          identity(providerID, 200) && identity(modelID, 300)) entry[role] = { providerID, modelID };
      }
      if (entry.harder || entry.easier) result[key] = entry;
    });
  return result;
};

/**
 * The single parser for `instanceDefaults`, shared by the settings read and the settings write.
 *
 * This used to live in `main.ts` as a private helper that listed six of the seven fields the
 * renderer knows about, so `preferredProvider` was deleted on every read and every save — a
 * control that looked saved and was silently discarded. Anything added to `InstanceDefaults`
 * must be copied here, and `instanceDefaults.test.ts` round-trips every field.
 */
export const parseInstanceDefaults = (value: unknown): Record<string, InstanceDefaults> => {
  if (!value || typeof value !== 'object') return {};
  const defaults: Record<string, InstanceDefaults> = {};
  Object.entries(value as Record<string, unknown>).forEach(([instanceId, raw]) => {
    // `defaults['__proto__'] = …` would set the record's prototype instead of adding a key, and
    // every instance would then inherit that entry. Same guard as the other record parsers.
    if (!instanceId || UNSAFE_RECORD_KEYS.has(instanceId) || !raw || typeof raw !== 'object') return;
    const entry = raw as Record<string, unknown>;
    const model = entry.model && typeof entry.model === 'object'
      ? (entry.model as Record<string, unknown>)
      : {};
    const providerID = typeof model.providerID === 'string' ? model.providerID : '';
    const modelID = typeof model.modelID === 'string' ? model.modelID : '';
    const modelVariant = typeof model.variant === 'string' && model.variant.length <= 80 ? model.variant : undefined;
    const agent = typeof entry.agent === 'string' && entry.agent.length > 0 && entry.agent.length <= 120
      ? entry.agent
      : undefined;
    const variant = typeof entry.variant === 'string' && entry.variant.length <= 80 ? entry.variant : undefined;
    const preferredProvider = typeof entry.preferredProvider === 'string' &&
      entry.preferredProvider.length > 0 &&
      entry.preferredProvider.length <= 200
      ? entry.preferredProvider
      : undefined;
    defaults[instanceId] = {
      ...(typeof entry.workspaceDirectory === 'string' && entry.workspaceDirectory.trim() && entry.workspaceDirectory.length <= 4096
        ? { workspaceDirectory: entry.workspaceDirectory.trim() } : {}),
      directory: typeof entry.directory === 'string' && entry.directory ? entry.directory : undefined,
      agent,
      model: providerID && modelID ? { providerID, modelID, variant: modelVariant } : undefined,
      variant,
      bypass: typeof entry.bypass === 'boolean' ? entry.bypass : undefined,
      markerColor: Number.isInteger(entry.markerColor) && Number(entry.markerColor) >= 0 && Number(entry.markerColor) < 12
        ? Number(entry.markerColor)
        : undefined,
      preferredProvider,
    };
  });
  return defaults;
};

export type EmberSettings = {
  theme: string;
  blobStyle: BlobStyle;
  /** Avatar size on the rail and beside the composer. */
  blobSize: BlobSize;
  /** Conversation prose in CSS pixels. */
  conversationFontSize: number;
  /** Composer textarea preset; medium is the 18px it has always used. */
  composerSize: TextSize;
  /** App chrome (rail, headers, menus, settings) preset. */
  interfaceSize: TextSize;
  /** Only list sessions active within this many hours; 0 means no limit. */
  sessionWindowHours: number;
  /** Instances switched off in the Instances menu; their sessions are filtered out everywhere. */
  hiddenInstances: string[];
  /** OpenChamber / external instances permanently forgotten from the instance list. */
  dismissedInstances?: string[];
  /** SSH config aliases dismissed from onboarding / connection setup. */
  dismissedSshHosts?: string[];
  /**
   * Hosts whose outage warning was dismissed; cleared when the host answers again. Only the
   * unreachable row is ever suppressed — an unsupported host keeps its settings warning.
   */
  dismissedOutages: string[];
  hideToolCalls: boolean;
  reasoningDisplay: ReasoningDisplay;
  /** Show the question & answer (`ask`) blocks. */
  showQuestions: boolean;
  /** Open tool rows expanded instead of on click. */
  expandToolCalls: boolean;
  /** `list` draws a row per tool group; `collapsed` folds the turn into one line. */
  toolDisplay: 'list' | 'collapsed';
  showMessageDetails: boolean;
  /** Legacy persisted preference; ignored by the renderer. */
  showAvatars: boolean;
  compactSpacing: boolean;
  compactRail: boolean;
  /** The session list's width: a blob dock, the familiar rail, or about half the window. */
  railMode: 'mini' | 'normal' | 'wide';
  autoFollow: boolean;
  /** Whether opening a session splits the view instead of taking it over. */
  splitView: boolean;
  /** The transcript's scrub rail (hidden automatically on short chats). */
  showActivityRail: boolean;
  instanceDefaults: Record<string, InstanceDefaults>;
  /** Omitted roles seed from the current composer model when choosing Ultra Delegator; patches replace the whole map. */
  delegatorModels?: Record<string, DelegatorModels>;
  sessionNotes: Record<string, StoredSessionNote[]>;
  quoteLinks: StoredQuoteLink[];
  /** Per-message read state by session key (`instance::session`); see `src/lib/readState.ts`. */
  readMarks: Record<string, StoredReadMark>;
  /** Epoch ms of the first launch that understood read marks; absent means it hasn't happened. */
  readSince?: number;
  /** Sessions whose unread messages should not raise notification indicators. */
  mutedSessions?: string[];
  /** Plain-task policy creation seeds awaiting their first exchange. Never migrate legacy automaticTitleSeeds. */
  taskTitleSeeds?: Record<string, string>;
  /** Manually snoozed session keys (`instance::session`); independent of hide, mute and read state. */
  snoozedSessions: string[];
  composerDrafts: Record<string, StoredComposerDraft>;
  scheduledSessionBindings: Record<string, string>;
  /** Archive finished scheduled-task runs once they're a day old. */
  autoArchiveScheduledRuns: boolean;
  /** Desktop-only. An absent choice never permits automatic network requests. */
  updateCheckConsent?: UpdateCheckConsent;
  avatarOverrides: Record<string, StoredAvatarOverride>;
  avatarAssignments: Record<string, StoredAvatarAssignment>;
  projectColorAssignments: Record<string, number>;
  /** Workspace: ordered open session keys ("instance::session"). */
  openSessions: string[];
  activeSession: string | null;
  /** Manually minimized sessions; sticky across resizes and restarts. */
  minimizedSessions: string[];
  /** Hearth endpoints: the pi transition target. */
  piEndpoints: PiEndpoint[];
  /**
   * Whether this app should run the harness it ships with on first launch. Absent means yes: an
   * install that has never touched the switch gets a working local host.
   */
  localHarnessEnabled: boolean;
  remoteAccessEnabled: boolean;
  /** Explicit HTTPS reverse proxy origin; absent means direct Tailscale HTTP. Desktop-only. */
  remoteAccessProxyOrigin?: string;
  /** Optional custom relay base URL for session sharing (defaults to https://share.getemberbots.com). Desktop-only. */
  shareRelayUrl?: string;
  remotePasswordConfigured: boolean;
  /** Whether the listener is actually bound, and where. Never assume "enabled" means "listening". */
  remoteAccessState: RemoteAccessState;
  /**
   * What the harness this app ships with is doing. Read-only and process-local, like
   * `remoteAccessState`: it describes this run, not the file.
   */
  localHarnessState?: {
    kind: LocalHarnessKind;
    url?: string;
    version?: string;
    notice: string | null;
  };
  /** Whether the local harness's token can be rotated by this app (see `LocalHarnessToken`). */
  localHarnessCanRotate?: boolean;
  /**
   * When the first-run guide was dismissed, or `undefined` if it has not been.
   *
   * A timestamp rather than a boolean so "they dismissed it in March" is answerable, and so a
   * migration can decide which installs predate the guide entirely (see `onboardedAt`).
   */
  /** A new installation still needs provider setup, even when its bundled Kiln is healthy. */
  onboardingStartedAt?: number;
  onboardingDismissedAt?: number;
  /**
   * When this install first had a *working* host — written once, by `main.ts`, the first time an
   * instance probes healthy.
   *
   * This is the flag that keeps the guide away from existing installs. Without it, upgrading to the
   * build that introduced the guide would show it to every existing user on their next launch:
   * their local harness is attached (or was never enabled), so `needsOnboarding` is true, and the
   * guide appears over a workspace they have used for months.
   */
  onboardedAt?: number;
  /** True when the settings file could not be read and was moved aside. */
  settingsRecovered: boolean;
};

/** Mirrors `RemoteState` in `remoteListener.ts`; the two tsconfig roots cannot import each other. */
export type RemoteAccessState = {
  status: 'off' | 'starting' | 'listening' | 'no-tailscale' | 'error';
  address?: string;
  port?: number;
  detail?: string;
  attempts: number;
  changedAt: number;
};

/**
 * What a remote browser is allowed to see of the desktop's settings.
 *
 * The remote page has no `piRequest` — it cannot call Hearth at all — but `GET /remote/settings`
 * used to hand it every endpoint's bearer token in plaintext, which outlived the remote password
 * and turned a shared 8-character secret into permanent full authority over every Hearth. The
 * remote surface gets the shape of an endpoint and whether a token exists, never the token.
 */
export const redactRemoteSettings = <T extends { piEndpoints?: Array<{ id: string; label: string; url: string; token: string; ssh?: SshEndpointConfig; container?: ContainerEndpointConfig }>; composerDrafts?: unknown; composerDraftChanges?: unknown; automaticUpdateChecks?: unknown; updateCheckConsent?: unknown; shareRelayUrl?: unknown }>(
  settings: T
): Omit<T, 'piEndpoints' | 'composerDrafts' | 'composerDraftChanges' | 'automaticUpdateChecks' | 'updateCheckConsent' | 'shareRelayUrl'> & {
  piEndpoints: Array<{ id: string; label: string; url: string; token: string; hasToken: boolean; ssh?: SshEndpointConfig }>;
  composerDrafts: Record<string, never>;
} => {
  const { piEndpoints: rawEndpoints, composerDrafts: _drafts, composerDraftChanges: _draftChanges, automaticUpdateChecks: _legacy, updateCheckConsent: _consent, shareRelayUrl: _shareRelayUrl, ...rest } = settings;
  return {
    ...(rest as Omit<T, 'piEndpoints' | 'composerDrafts' | 'composerDraftChanges' | 'automaticUpdateChecks' | 'updateCheckConsent' | 'shareRelayUrl'>),
    composerDrafts: {},
    piEndpoints: (rawEndpoints ?? []).map(({ id, label, url, token, ssh }) => ({
      id,
      label,
      url,
      // Empty string, not `undefined`: the renderer's `maskToken` and its length checks expect one,
      // and `hasToken` is what a client should branch on.
      token: '',
      hasToken: Boolean(token),
      ...(ssh ? { ssh } : {}),
    })),
  };
};

/**
 * Endpoint tokens, desktop drafts, and host-network controls are desktop-only. A remote client that
 * posts `piEndpoints` would send the redacted `''` back, and `parsePiEndpoints` requires a non-empty
 * token — so accepting the field from remote would silently delete every Hearth endpoint. Desktop
 * `composerDrafts` / `composerDraftChanges` are also excluded in both directions so remote browsers
 * can neither read nor overwrite unsent desktop drafts.
 */
export const withoutDesktopOnlySettings = (patch: unknown): unknown => {
  if (!patch || typeof patch !== 'object') return patch;
  const {
    piEndpoints: _ignored,
    composerDrafts: _drafts,
    composerDraftChanges: _draftChanges,
    remoteAccessProxyOrigin: _proxy,
    shareRelayUrl: _shareRelay,
    remoteAccessEnabled: _remote,
    remotePassword: _password,
    automaticUpdateChecks: _legacy,
    updateCheckConsent: _consent,
    ...rest
  } = patch as Record<string, unknown>;
  return rest;
};
