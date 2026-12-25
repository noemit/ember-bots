import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import * as fs from 'node:fs';
import { createServer } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  buildImageCommand,
  CONTAINER_ENTRYPOINT_SCRIPT,
  dataVolumeNameFor,
  DEFAULT_CONTAINER_CPUS,
  DEFAULT_CONTAINER_MEMORY_MB,
  defaultContainerRunner,
  detectHostEnvironment,
  ensureVolumeCommand,
  generateContainerfile,
  imageExistsCommand,
  inspectContainerCommand,
  inspectVolumeCommand,
  isValidContainerName,
  isValidHostPort,
  isValidImageRef,
  isValidVolumeName,
  isValidWorkspaceHostPath,
  normalizeHostArch,
  normalizeHostPlatform,
  preferredRuntimesForHost,
  probeSingleRuntime,
  removeContainerCommand,
  removeVolumeCommand,
  runContainerCommand,
  runtimeLabel,
  seedContainerVolumesCommand,
  slugifyContainerName,
  startContainerCommand,
  startRuntimeCommand,
  stopContainerCommand,
  workspaceVolumeNameFor,
  type ContainerCommandRunner,
  type ContainerCredentialPassthrough,
  type ContainerEndpointConfig,
  type ContainerExecResult,
  type ContainerLifetime,
  type ContainerPlatform,
  type ContainerPreset,
  type ContainerProbeResult,
  type ContainerRuntimeKind,
  type HostEnvironmentInfo,
} from './containerRuntime';
import { tightenPermissions } from './permissions';
import { DEFAULT_RELEASE_DOWNLOAD_BASE } from './sshBootstrap';
import { generateToken } from './tokenWords';
import type { PiEndpoint } from './transport';

export type CreateContainerRequest = {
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

export type CreateContainerResult =
  | {
      ok: true;
      endpoint: PiEndpoint;
      message: string;
      seededCredentials: string[];
    }
  | {
      ok: false;
      message: string;
    };

export type ContainerActionKind = 'start' | 'stop' | 'restart' | 'update';

export type ContainerActionResult = {
  ok: boolean;
  message: string;
  endpoint?: PiEndpoint;
};

export type RemoveContainerMode = 'disconnect-only' | 'remove-container' | 'delete-all';

export type ContainerManagerOptions = {
  emberHome: string;
  appVersion: string;
  /** Optional local bundled Linux binary path (reused on Linux matching arch to skip download). */
  bundledLinuxBinaryPath?: string;
  /** Architecture of `bundledLinuxBinaryPath`; defaults to `process.arch`. */
  bundledLinuxBinaryArch?: string;
  releaseBaseUrl?: string;
  host?: HostEnvironmentInfo;
  runner?: ContainerCommandRunner;
  fetchImpl?: typeof fetch;
  allocatePort?: () => Promise<number>;
  probeHealth?: (url: string, token: string) => Promise<{ ok: boolean; version?: string }>;
  healthTimeoutMs?: number;
  healthPollIntervalMs?: number;
};

const MAX_MANIFEST_BYTES = 1 * 1024 * 1024;
const MAX_BINARY_DOWNLOAD_BYTES = 256 * 1024 * 1024;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

const allocateLoopbackPort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => (port > 0 ? resolve(port) : reject(new Error('Could not allocate a free loopback port'))));
    });
  });

const validateReleaseBaseUrl = (rawBase: string): string => {
  let parsed: URL;
  try {
    parsed = new URL(rawBase);
  } catch {
    throw new Error('Ember’s release download address is invalid. Check your configuration and try again.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Ember’s release download address cannot contain embedded credentials.');
  }
  const isLoopback = LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
    throw new Error('Ember requires HTTPS when downloading Kiln release binaries.');
  }
  return rawBase.replace(/\/+$/, '');
};

const readBoundedBytes = async (response: Response, maxBytes: number, label: string): Promise<Uint8Array> => {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`The downloaded ${label} exceeded Ember’s safety size limit.`);
  }
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) {
      throw new Error(`The downloaded ${label} exceeded Ember’s safety size limit.`);
    }
    return bytes;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error(`The downloaded ${label} exceeded Ember’s safety size limit.`);
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
};

/**
 * Verify a container Kiln instance using Ember's S3 challenge-response protocol:
 * prove the loopback listener already holds our private token BEFORE transmitting it,
 * refuse HTTP redirects, and require `service === 'hearth'`.
 */
export const defaultProbeHealth = async (
  url: string,
  token: string,
  fetchImpl: typeof fetch = fetch
): Promise<{ ok: boolean; version?: string }> => {
  const baseUrl = url.replace(/\/+$/, '');
  try {
    const nonce = randomBytes(16).toString('hex');
    const challengeRes = await fetchImpl(`${baseUrl}/health/challenge?nonce=${nonce}`, {
      redirect: 'error',
      signal: AbortSignal.timeout(3_000),
    });
    if (!challengeRes.ok) return { ok: false };
    const challengeBody = (await challengeRes.json().catch(() => ({}))) as {
      service?: unknown;
      proof?: unknown;
    };
    if (
      challengeBody.service !== 'hearth' ||
      typeof challengeBody.proof !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(challengeBody.proof)
    ) {
      return { ok: false };
    }
    const expected = createHmac('sha256', token).update(`kiln-health:${nonce}`).digest('hex');
    const actualBuf = Buffer.from(challengeBody.proof.toLowerCase(), 'hex');
    const expectedBuf = Buffer.from(expected, 'hex');
    if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
      return { ok: false };
    }

    const res = await fetchImpl(`${baseUrl}/health`, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(3_000),
    });
    if (!res.ok) return { ok: false };
    const body = (await res.json().catch(() => ({}))) as { service?: unknown; version?: unknown };
    if (body.service !== 'hearth') return { ok: false };
    return { ok: true, version: typeof body.version === 'string' ? body.version : undefined };
  } catch {
    return { ok: false };
  }
};

const parseGitConfigValue = (rawValue: string): string => {
  const trimmed = rawValue.trim();
  if (!trimmed) return '';

  let inDoubleQuote = false;
  let inSingleQuote = false;
  let escaped = false;
  let out = '';

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    if (escaped) {
      if (ch === 'n') out += ' ';
      else if (ch === 't') out += '\t';
      else out += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && !inSingleQuote) {
      escaped = true;
      continue;
    }
    if (ch === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote;
      continue;
    }
    if (ch === "'" && !inDoubleQuote && out.length === 0 && trimmed.endsWith("'")) {
      inSingleQuote = true;
      continue;
    }
    if (ch === "'" && inSingleQuote && i === trimmed.length - 1) {
      inSingleQuote = false;
      continue;
    }
    if (!inDoubleQuote && !inSingleQuote && (ch === '#' || ch === ';')) {
      break;
    }
    out += ch;
  }

  // Strip control characters and trim trailing unquoted whitespace.
  let clean = '';
  for (let i = 0; i < out.length; i += 1) {
    const code = out.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) clean += out[i]!;
  }
  return clean.trim();
};

/** Extract ONLY safe `[user] name` and `email` from the host's `~/.gitconfig` (never tokens or URLs). */
export const extractSafeGitIdentity = (gitconfigText: string): { name?: string; email?: string } => {
  let inUser = false;
  let name: string | undefined;
  let email: string | undefined;
  for (const rawLine of gitconfigText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    if (line.startsWith('[')) {
      inUser = /^\[user\]\s*(?:[#;].*)?$/i.test(line);
      continue;
    }
    if (!inUser) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    const val = parseGitConfigValue(line.slice(eq + 1));
    if (key === 'name' && val) name = val.slice(0, 120);
    if (key === 'email' && val) email = val.slice(0, 160);
  }
  return { ...(name ? { name } : {}), ...(email ? { email } : {}) };
};

const formatGitConfigValue = (value: string): string => {
  const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `"${escaped}"`;
};

const parseSha256Sums = (text: string, filename: string): string | null => {
  for (const line of text.split(/\r?\n/)) {
    const match = /^([a-fA-F0-9]{64})\s+\*?(.+)$/.exec(line.trim());
    if (!match) continue;
    const candidate = match[2]!.trim().replace(/^\.\//, '');
    if (candidate === filename || path.posix.basename(candidate) === filename) {
      return match[1]!.toLowerCase();
    }
  }
  return null;
};

const isNotFoundRuntimeError = (res: ContainerExecResult): boolean =>
  /no such (container|volume|object)|not found|does not exist/i.test(`${res.stderr}\n${res.stdout}`);

const runtimeObjectExists = (res: ContainerExecResult): boolean => {
  if (res.code !== 0) return false;
  const trimmed = res.stdout.trim();
  return trimmed.length > 0 && trimmed !== '[]' && trimmed !== 'null';
};

const waitForContainerHealth = async (
  url: string,
  token: string,
  probeHealth: (url: string, token: string) => Promise<{ ok: boolean; version?: string }>,
  timeoutMs = 25_000,
  pollIntervalMs = 400
): Promise<{ ok: boolean; version?: string }> => {
  const deadline = Date.now() + timeoutMs;
  do {
    const res = await probeHealth(url, token);
    if (res.ok) return res;
    if (Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  } while (Date.now() < deadline);
  return { ok: false };
};

const validateExistingWorkspaceDir = (workspaceHostPath: string): string | null => {
  if (!isValidWorkspaceHostPath(workspaceHostPath)) {
    return `Workspace folder path is not supported: ${workspaceHostPath}. Choose an absolute folder without colons or commas.`;
  }
  try {
    const stat = fs.statSync(workspaceHostPath);
    if (!stat.isDirectory()) {
      return `Workspace path is a file, not a folder: ${workspaceHostPath}. Choose a folder or use an isolated workspace.`;
    }
  } catch {
    return `Workspace folder does not exist: ${workspaceHostPath}. Choose an existing folder or use an isolated workspace.`;
  }
  return null;
};

const isValidGhToken = (token: string): boolean =>
  token.length >= 12 && token.length <= 4096 && /^[^\s]+$/.test(token) && !token.includes('\0');

export class ContainerManager {
  private readonly opts: ContainerManagerOptions;
  private readonly host: HostEnvironmentInfo;
  private readonly runner: ContainerCommandRunner;
  private readonly fetchImpl: typeof fetch;
  private readonly allocatePort: () => Promise<number>;
  private readonly probeHealth: (url: string, token: string) => Promise<{ ok: boolean; version?: string }>;

  constructor(opts: ContainerManagerOptions) {
    this.opts = opts;
    this.host = opts.host ?? detectHostEnvironment();
    this.runner = opts.runner ?? defaultContainerRunner;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.allocatePort = opts.allocatePort ?? allocateLoopbackPort;
    this.probeHealth = opts.probeHealth ?? ((url, token) => defaultProbeHealth(url, token, this.fetchImpl));
  }

  private containersRoot(): string {
    return path.join(this.opts.emberHome, 'containers');
  }

  private binaryCacheDir(): string {
    return path.join(this.opts.emberHome, 'container-cache');
  }

  private hasLocalProvidersAuth(): boolean {
    const authPath = path.join(this.opts.emberHome, 'auth.json');
    try {
      const raw = fs.readFileSync(authPath, 'utf8').trim();
      return raw.length > 2 && raw !== '{}';
    } catch {
      return false;
    }
  }

  private readHostGitIdentity(): { name?: string; email?: string } {
    try {
      const text = fs.readFileSync(path.join(os.homedir(), '.gitconfig'), 'utf8');
      return extractSafeGitIdentity(text);
    } catch {
      return {};
    }
  }

  /** Check GitHub CLI login availability without extracting the live secret token. */
  private async hasHostGhAuth(): Promise<boolean> {
    const res = await this.runner('gh', ['auth', 'status'], { timeoutMs: 4_000 });
    return res.code === 0;
  }

  private async readHostGhToken(): Promise<string | null> {
    const res = await this.runner('gh', ['auth', 'token'], { timeoutMs: 4_000 });
    if (res.code !== 0) return null;
    const token = res.stdout.trim();
    return isValidGhToken(token) ? token : null;
  }

  async probe(): Promise<ContainerProbeResult> {
    const order = preferredRuntimesForHost(this.host);
    const recommendedRuntime = order[0]!;
    const [runtimes, hasGhAuth] = await Promise.all([
      Promise.all(
        order.map((runtime, index) =>
          probeSingleRuntime(runtime, this.host, index === 0, this.runner)
        )
      ),
      this.hasHostGhAuth().catch(() => false),
    ]);

    const readyRuntime = runtimes.find((entry) => entry.running)?.runtime ?? null;
    const startableRuntime =
      readyRuntime === null ? (runtimes.find((entry) => entry.installed && entry.canStart)?.runtime ?? null) : null;
    const gitId = this.readHostGitIdentity();

    return {
      platform: normalizeHostPlatform(this.host.platform),
      arch: normalizeHostArch(this.host.arch),
      recommendedRuntime,
      runtimes,
      readyRuntime,
      startableRuntime,
      availableCredentials: {
        providers: this.hasLocalProvidersAuth(),
        gitIdentity: Boolean(gitId.name || gitId.email),
        ghToken: hasGhAuth,
      },
    };
  }

  async startRuntime(runtime: ContainerRuntimeKind): Promise<{ ok: boolean; message: string }> {
    const spec = startRuntimeCommand(runtime);
    if (!spec) {
      return {
        ok: false,
        message: `Start ${runtimeLabel(runtime)} using your system tools, then choose Re-check runtimes.`,
      };
    }
    const res = await this.runner(spec.file, spec.args, { timeoutMs: 60_000 });
    if (res.code !== 0) {
      const detail = (res.stderr || res.stdout).trim().split(/\r?\n/)[0] ?? '';
      return {
        ok: false,
        message: `Ember couldn’t start ${runtimeLabel(runtime)}${detail ? ` (${detail})` : ''}. Run \`${spec.file} ${spec.args.join(' ')}\` in your terminal and try again.`,
      };
    }
    return { ok: true, message: `${runtimeLabel(runtime)} is now running.` };
  }

  private async ensureLinuxKilnBinary(
    forceRefresh = false
  ): Promise<{ binaryPath: string; filename: string; versionTag: string; platform?: ContainerPlatform }> {
    const hostArch: 'arm64' | 'x64' = this.host.arch === 'arm64' ? 'arm64' : 'x64';
    const bundledArch: 'arm64' | 'x64' =
      (this.opts.bundledLinuxBinaryArch ?? process.arch) === 'arm64' ? 'arm64' : 'x64';
    const versionTag = (this.opts.appVersion || 'local').replace(/[^a-zA-Z0-9._-]/g, '-');

    // On Linux with matching arch, reuse the already-bundled Kiln/Tinder binary if available.
    if (
      !forceRefresh &&
      this.host.platform === 'linux' &&
      hostArch === bundledArch &&
      this.opts.bundledLinuxBinaryPath &&
      fs.existsSync(this.opts.bundledLinuxBinaryPath)
    ) {
      return {
        binaryPath: this.opts.bundledLinuxBinaryPath,
        filename: `tinder-linux-${hostArch}`,
        versionTag,
      };
    }

    const cacheDir = this.binaryCacheDir();
    fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
    tightenPermissions(cacheDir, 0o700);

    const nativeFilename = `tinder-linux-${hostArch}`;
    const nativeCachedPath = path.join(cacheDir, `${nativeFilename}-${versionTag}`);
    if (!forceRefresh && fs.existsSync(nativeCachedPath)) {
      return { binaryPath: nativeCachedPath, filename: nativeFilename, versionTag };
    }

    const base = validateReleaseBaseUrl(this.opts.releaseBaseUrl ?? DEFAULT_RELEASE_DOWNLOAD_BASE);
    const sumsRes = await this.fetchImpl(`${base}/SHA256SUMS-linux.txt`, {
      signal: AbortSignal.timeout(20_000),
    });
    if (!sumsRes.ok) {
      throw new Error(
        'Ember could not download Kiln’s release checksums from GitHub Releases. Check your internet connection and try again.'
      );
    }
    const sumsBytes = await readBoundedBytes(sumsRes, MAX_MANIFEST_BYTES, 'release checksum manifest');
    const sumsText = Buffer.from(sumsBytes).toString('utf8');

    let filename = nativeFilename;
    let platform: ContainerPlatform | undefined;
    let expectedHash = parseSha256Sums(sumsText, filename);

    // Releases currently publish tinder-linux-x64; on arm64 hosts fall back to x64 + --platform linux/amd64.
    if (!expectedHash && hostArch === 'arm64') {
      const fallbackHash = parseSha256Sums(sumsText, 'tinder-linux-x64');
      if (fallbackHash) {
        filename = 'tinder-linux-x64';
        platform = 'linux/amd64';
        expectedHash = fallbackHash;
      }
    }

    if (!expectedHash) {
      throw new Error(`Ember could not find a checksum for ${filename} in SHA256SUMS-linux.txt.`);
    }

    const cachedPath = path.join(cacheDir, `${filename}-${versionTag}`);
    if (!forceRefresh && fs.existsSync(cachedPath)) {
      const existingBytes = fs.readFileSync(cachedPath);
      const existingHash = createHash('sha256').update(existingBytes).digest('hex').toLowerCase();
      if (existingHash === expectedHash) {
        return { binaryPath: cachedPath, filename, versionTag, ...(platform ? { platform } : {}) };
      }
    }

    const binRes = await this.fetchImpl(`${base}/${filename}`, { signal: AbortSignal.timeout(120_000) });
    if (!binRes.ok) {
      throw new Error(
        `Ember could not download ${filename} from GitHub Releases. Check your connection and try again.`
      );
    }
    const bytes = await readBoundedBytes(binRes, MAX_BINARY_DOWNLOAD_BYTES, filename);
    const actualHash = createHash('sha256').update(bytes).digest('hex').toLowerCase();
    if (actualHash !== expectedHash) {
      throw new Error(
        `Checksum verification failed for ${filename}. Ember refused to build the container image.`
      );
    }

    const tmpPath = `${cachedPath}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`;
    try {
      fs.writeFileSync(tmpPath, bytes, { mode: 0o755 });
      fs.renameSync(tmpPath, cachedPath);
    } catch (error) {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // ignore cleanup error
      }
      throw error;
    }
    return { binaryPath: cachedPath, filename, versionTag, ...(platform ? { platform } : {}) };
  }

  private async ensureImage(
    runtime: ContainerRuntimeKind,
    preset: ContainerPreset,
    forceRebuild = false
  ): Promise<{ imageTag: string; versionTag: string; platform?: ContainerPlatform }> {
    const { binaryPath, filename, versionTag, platform } = await this.ensureLinuxKilnBinary(forceRebuild);
    const archSuffix = platform === 'linux/amd64' && this.host.arch === 'arm64' ? '-amd64' : '';
    const imageTag = `ember-kiln-${preset}${archSuffix}:${versionTag}`;

    if (!forceRebuild) {
      const checkSpec = imageExistsCommand(runtime, imageTag);
      const exists = await this.runner(checkSpec.file, checkSpec.args, { timeoutMs: 10_000 });
      if (exists.code === 0 && exists.stdout.trim() !== '[]') {
        return { imageTag, versionTag, ...(platform ? { platform } : {}) };
      }
    }

    const cacheDir = this.binaryCacheDir();
    fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
    tightenPermissions(cacheDir, 0o700);
    const buildDir = path.join(
      cacheDir,
      `build-${preset}-${versionTag}-${randomBytes(6).toString('hex')}`
    );
    fs.mkdirSync(buildDir, { recursive: true, mode: 0o700 });
    tightenPermissions(buildDir, 0o700);

    try {
      fs.copyFileSync(binaryPath, path.join(buildDir, filename));
      fs.chmodSync(path.join(buildDir, filename), 0o755);
      fs.writeFileSync(path.join(buildDir, 'ember-container-entrypoint.sh'), CONTAINER_ENTRYPOINT_SCRIPT, {
        mode: 0o755,
      });
      const containerfilePath = path.join(buildDir, 'Containerfile');
      fs.writeFileSync(containerfilePath, generateContainerfile(preset, filename), { mode: 0o644 });

      const buildSpec = buildImageCommand(runtime, imageTag, containerfilePath, buildDir, platform);
      const built = await this.runner(buildSpec.file, buildSpec.args, { timeoutMs: 300_000 });
      if (built.code !== 0) {
        const detail = (built.stderr || built.stdout).trim().split(/\r?\n/).slice(-3).join(' ');
        throw new Error(
          `Ember couldn’t build the ${preset} container image with ${runtimeLabel(runtime)}${detail ? ` (${detail.slice(0, 220)})` : ''}.`
        );
      }
    } finally {
      try {
        fs.rmSync(buildDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
    }

    return { imageTag, versionTag, ...(platform ? { platform } : {}) };
  }

  /** Build in-memory stdin seed lines (`<key>:<mode>:<base64>`) without writing secrets to host disk. */
  private async buildSeedPayload(
    token: string,
    passthrough: ContainerCredentialPassthrough
  ): Promise<{ stdinPayload: string; seeded: string[] }> {
    const entries: Array<{ key: string; mode: string; content: Buffer }> = [
      { key: 'hearth.token', mode: '0600', content: Buffer.from(`${token}\n`, 'utf8') },
    ];
    const seeded: string[] = [];

    if (passthrough.providers) {
      const srcAuth = path.join(this.opts.emberHome, 'auth.json');
      if (fs.existsSync(srcAuth)) {
        entries.push({ key: 'auth.json', mode: '0600', content: fs.readFileSync(srcAuth) });
        seeded.push('model provider credentials');
      }
      const srcCustom = path.join(this.opts.emberHome, 'custom-providers.json');
      if (fs.existsSync(srcCustom)) {
        entries.push({
          key: 'custom-providers.json',
          mode: '0600',
          content: fs.readFileSync(srcCustom),
        });
      }
    }

    if (passthrough.gitIdentity) {
      const id = this.readHostGitIdentity();
      if (id.name || id.email) {
        const lines = ['[user]'];
        if (id.name) lines.push(`\tname = ${formatGitConfigValue(id.name)}`);
        if (id.email) lines.push(`\temail = ${formatGitConfigValue(id.email)}`);
        entries.push({
          key: 'gitconfig',
          mode: '0644',
          content: Buffer.from(`${lines.join('\n')}\n`, 'utf8'),
        });
        seeded.push('Git author name/email');
      }
    }

    if (passthrough.ghToken) {
      const ghToken = await this.readHostGhToken();
      if (ghToken) {
        const ghYaml = `github.com:\n    oauth_token: ${JSON.stringify(ghToken)}\n    git_protocol: https\n`;
        entries.push({
          key: 'gh-hosts.yml',
          mode: '0600',
          content: Buffer.from(ghYaml, 'utf8'),
        });
        seeded.push('GitHub CLI token');
      }
    }

    const stdinPayload =
      entries.map((entry) => `${entry.key}:${entry.mode}:${entry.content.toString('base64')}`).join('\n') +
      '\n';
    return { stdinPayload, seeded };
  }

  private async runtimeHasCollision(
    runtime: ContainerRuntimeKind,
    candidate: string
  ): Promise<boolean> {
    const [containerCheck, dataVolCheck, wsVolCheck] = await Promise.all([
      this.runner(
        inspectContainerCommand(runtime, candidate).file,
        inspectContainerCommand(runtime, candidate).args,
        { timeoutMs: 8_000 }
      ),
      this.runner(
        inspectVolumeCommand(runtime, dataVolumeNameFor(candidate)).file,
        inspectVolumeCommand(runtime, dataVolumeNameFor(candidate)).args,
        { timeoutMs: 8_000 }
      ),
      this.runner(
        inspectVolumeCommand(runtime, workspaceVolumeNameFor(candidate)).file,
        inspectVolumeCommand(runtime, workspaceVolumeNameFor(candidate)).args,
        { timeoutMs: 8_000 }
      ),
    ]);
    return (
      runtimeObjectExists(containerCheck) ||
      runtimeObjectExists(dataVolCheck) ||
      runtimeObjectExists(wsVolCheck)
    );
  }

  private async pickUniqueContainerName(
    label: string,
    runtime: ContainerRuntimeKind,
    existingEndpoints: readonly PiEndpoint[]
  ): Promise<string> {
    const usedNames = new Set(
      existingEndpoints.map((entry) => entry.container?.containerName).filter((v): v is string => Boolean(v))
    );
    const usedIds = new Set(existingEndpoints.map((entry) => entry.id));

    for (let attempt = 0; attempt < 16; attempt += 1) {
      const suffix = attempt === 0 ? undefined : randomBytes(3).toString('hex');
      const candidate = slugifyContainerName(label, suffix);
      if (usedNames.has(candidate) || usedIds.has(`pi:${candidate}`)) continue;
      if (await this.runtimeHasCollision(runtime, candidate)) continue;
      return candidate;
    }
    throw new Error('Ember could not choose a unique container name. Try a different name and retry.');
  }

  private async allocateUnusedPort(existingEndpoints: readonly PiEndpoint[]): Promise<number> {
    const usedPorts = new Set<number>();
    for (const ep of existingEndpoints) {
      if (ep.container?.hostPort) usedPorts.add(ep.container.hostPort);
      try {
        const parsed = new URL(ep.url);
        const port = Number(parsed.port);
        if (Number.isInteger(port) && port > 0) usedPorts.add(port);
      } catch {
        // ignore invalid URL
      }
    }
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const port = await this.allocatePort();
      if (isValidHostPort(port) && !usedPorts.has(port)) return port;
    }
    throw new Error('Ember could not allocate a free loopback port for this container. Try again.');
  }

  async create(
    request: CreateContainerRequest,
    existingEndpoints: readonly PiEndpoint[]
  ): Promise<CreateContainerResult> {
    const label = String(request.label ?? '').trim();
    if (!label) {
      return { ok: false, message: 'Give your container a name before creating it.' };
    }

    const probe = await this.probe();
    const chosenRuntime = request.runtime ?? probe.readyRuntime ?? probe.recommendedRuntime;
    const runtimeInfo = probe.runtimes.find((r) => r.runtime === chosenRuntime);
    if (!runtimeInfo?.installed) {
      return {
        ok: false,
        message: `${runtimeLabel(chosenRuntime)} is not installed yet. Install it using the command shown above, then choose Re-check runtimes.`,
      };
    }
    if (!runtimeInfo.running) {
      return {
        ok: false,
        message: `${runtimeLabel(chosenRuntime)} is installed but not running. Start the runtime first and try again.`,
      };
    }

    const workspaceHostPath = request.workspaceHostPath?.trim() || undefined;
    if (workspaceHostPath) {
      const workspaceError = validateExistingWorkspaceDir(workspaceHostPath);
      if (workspaceError) {
        return { ok: false, message: workspaceError };
      }
    }

    const preset: ContainerPreset = request.preset === 'minimal' ? 'minimal' : 'developer';
    const lifetime: ContainerLifetime = request.lifetime === 'ember' ? 'ember' : 'persistent';
    const cpus = Number.isFinite(request.cpus) ? Math.max(1, Math.min(32, Math.round(request.cpus!))) : DEFAULT_CONTAINER_CPUS;
    const memoryMb = Number.isFinite(request.memoryMb)
      ? Math.max(512, Math.min(65_536, Math.round(request.memoryMb!)))
      : DEFAULT_CONTAINER_MEMORY_MB;
    const passthrough: ContainerCredentialPassthrough = {
      providers: request.passthrough?.providers !== false,
      gitIdentity: request.passthrough?.gitIdentity !== false,
      ghToken: request.passthrough?.ghToken === true,
    };

    let createdContainerName: string | undefined;
    let createdDataVolume: string | undefined;
    let createdWorkspaceVolume: string | undefined;

    try {
      // 1. Build/ensure image first (can take minutes) before allocating port or creating volumes.
      const { imageTag, versionTag, platform } = await this.ensureImage(chosenRuntime, preset);

      // 2. Pick a unique container name checking both saved endpoints and runtime state.
      const containerName = await this.pickUniqueContainerName(label, chosenRuntime, existingEndpoints);
      const dataVolume = dataVolumeNameFor(containerName);
      const workspaceVolume = workspaceVolumeNameFor(containerName);

      // 3. Allocate loopback port right before running the container to minimize TOCTOU window.
      const hostPort = await this.allocateUnusedPort(existingEndpoints);
      const token = generateToken();

      // 4. Create named volumes (checking exit codes for both).
      const volSpec = ensureVolumeCommand(chosenRuntime, dataVolume);
      const volRes = await this.runner(volSpec.file, volSpec.args, { timeoutMs: 20_000 });
      if (volRes.code !== 0) {
        throw new Error(`Could not create data volume ${dataVolume} in ${runtimeLabel(chosenRuntime)}.`);
      }
      createdDataVolume = dataVolume;

      if (!workspaceHostPath) {
        const wsSpec = ensureVolumeCommand(chosenRuntime, workspaceVolume);
        const wsRes = await this.runner(wsSpec.file, wsSpec.args, { timeoutMs: 20_000 });
        if (wsRes.code !== 0) {
          throw new Error(
            `Could not create workspace volume ${workspaceVolume} in ${runtimeLabel(chosenRuntime)}.`
          );
        }
        createdWorkspaceVolume = workspaceVolume;
      }

      // 5. Seed volumes over stdin (zero plaintext secrets on host disk + fixes volume ownership).
      const { stdinPayload, seeded } = await this.buildSeedPayload(token, passthrough);
      const seedSpec = seedContainerVolumesCommand({
        runtime: chosenRuntime,
        hostPlatform: this.host.platform,
        image: imageTag,
        dataVolume,
        workspaceVolume: workspaceHostPath ? undefined : workspaceVolume,
        rootless: runtimeInfo.rootless === true,
        platform,
      });
      const seedRes = await this.runner(seedSpec.file, seedSpec.args, {
        timeoutMs: 30_000,
        input: stdinPayload,
      });
      if (seedRes.code !== 0) {
        const detail = (seedRes.stderr || seedRes.stdout).trim().split(/\r?\n/)[0] ?? '';
        throw new Error(
          `Ember couldn’t initialize ${containerName} storage in ${runtimeLabel(chosenRuntime)}${detail ? ` (${detail})` : ''}.`
        );
      }

      // 6. Start the long-lived container.
      const runSpec = runContainerCommand({
        runtime: chosenRuntime,
        hostPlatform: this.host.platform,
        containerName,
        image: imageTag,
        hostPort,
        dataVolume,
        workspaceHostPath,
        workspaceReadOnly: request.workspaceReadOnly === true,
        workspaceVolume,
        cpus,
        memoryMb,
        lifetime,
        rootless: runtimeInfo.rootless === true,
        platform,
      });
      const runRes = await this.runner(runSpec.file, runSpec.args, { timeoutMs: 60_000 });
      if (runRes.code !== 0) {
        const detail = (runRes.stderr || runRes.stdout).trim().split(/\r?\n/)[0] ?? '';
        throw new Error(
          `Ember couldn’t start ${containerName} via ${runtimeLabel(chosenRuntime)}${detail ? ` (${detail})` : ''}.`
        );
      }
      createdContainerName = containerName;

      // 7. Wait for Kiln to answer and prove token ownership via challenge-response.
      const url = `http://127.0.0.1:${hostPort}`;
      const health = await waitForContainerHealth(
        url,
        token,
        this.probeHealth,
        this.opts.healthTimeoutMs ?? 25_000,
        this.opts.healthPollIntervalMs ?? 400
      );
      if (!health.ok) {
        throw new Error(
          `${containerName} started, but Kiln did not answer on ${url} within 25 seconds. Check container logs with \`${chosenRuntime === 'apple-container' ? 'container' : chosenRuntime === 'wsl-podman' ? 'wsl -- podman' : chosenRuntime} logs ${containerName}\` and try again.`
        );
      }

      const containerConfig: ContainerEndpointConfig = {
        runtime: chosenRuntime,
        containerName,
        image: imageTag,
        preset,
        hostPort,
        dataVolume,
        ...(workspaceHostPath
          ? { workspaceHostPath, ...(request.workspaceReadOnly ? { workspaceReadOnly: true } : {}) }
          : { workspaceVolume }),
        cpus,
        memoryMb,
        lifetime,
        kilnVersion: health.version ?? versionTag,
        passthrough,
      };

      const endpoint: PiEndpoint = {
        id: `pi:${containerName}`,
        label,
        url,
        token,
        container: containerConfig,
      };

      const credNote = seeded.length > 0 ? ` Copied ${seeded.join(', ')}.` : '';
      return {
        ok: true,
        endpoint,
        seededCredentials: seeded,
        message: `${label} is running in ${runtimeLabel(chosenRuntime)} and connected to Ember.${credNote}`,
      };
    } catch (error) {
      // Roll back partial container & newly-created volumes so failures never leave orphans.
      if (createdContainerName) {
        const rmSpec = removeContainerCommand(chosenRuntime, createdContainerName);
        await this.runner(rmSpec.file, rmSpec.args, { timeoutMs: 15_000 }).catch(() => {});
      }
      if (createdDataVolume) {
        const volRm = removeVolumeCommand(chosenRuntime, createdDataVolume);
        await this.runner(volRm.file, volRm.args, { timeoutMs: 15_000 }).catch(() => {});
      }
      if (createdWorkspaceVolume) {
        const wsRm = removeVolumeCommand(chosenRuntime, createdWorkspaceVolume);
        await this.runner(wsRm.file, wsRm.args, { timeoutMs: 15_000 }).catch(() => {});
      }
      return {
        ok: false,
        message:
          error instanceof Error
            ? error.message
            : 'Ember could not create this container. Check that your container runtime is running and try again.',
      };
    }
  }

  async performAction(
    endpoint: PiEndpoint,
    action: ContainerActionKind
  ): Promise<ContainerActionResult> {
    const cfg = endpoint.container;
    if (!cfg || !isValidContainerName(cfg.containerName)) {
      return { ok: false, message: 'This endpoint is not an Ember-managed container.' };
    }

    if (action === 'stop') {
      const spec = stopContainerCommand(cfg.runtime, cfg.containerName);
      const res = await this.runner(spec.file, spec.args, { timeoutMs: 30_000 });
      if (res.code !== 0) {
        return {
          ok: false,
          message: `Ember couldn’t stop ${endpoint.label}. Check ${runtimeLabel(cfg.runtime)} and try again.`,
        };
      }
      return { ok: true, message: `${endpoint.label} stopped.` };
    }

    if (action === 'start') {
      const spec = startContainerCommand(cfg.runtime, cfg.containerName);
      const res = await this.runner(spec.file, spec.args, { timeoutMs: 30_000 });
      if (res.code !== 0) {
        return {
          ok: false,
          message: `Ember couldn’t start ${endpoint.label}. Check ${runtimeLabel(cfg.runtime)} and try again.`,
        };
      }
      const health = await waitForContainerHealth(
        endpoint.url,
        endpoint.token,
        this.probeHealth,
        this.opts.healthTimeoutMs ?? 15_000,
        this.opts.healthPollIntervalMs ?? 400
      );
      if (!health.ok) {
        return {
          ok: false,
          message: `${endpoint.label} started, but Kiln did not answer within 15 seconds. Check ${runtimeLabel(cfg.runtime)} logs and try again.`,
        };
      }
      return { ok: true, message: `${endpoint.label} started.` };
    }

    if (action === 'restart') {
      const stopSpec = stopContainerCommand(cfg.runtime, cfg.containerName);
      await this.runner(stopSpec.file, stopSpec.args, { timeoutMs: 30_000 });
      const startSpec = startContainerCommand(cfg.runtime, cfg.containerName);
      const res = await this.runner(startSpec.file, startSpec.args, { timeoutMs: 30_000 });
      if (res.code !== 0) {
        return {
          ok: false,
          message: `Ember couldn’t restart ${endpoint.label}. Check ${runtimeLabel(cfg.runtime)} and try again.`,
        };
      }
      const health = await waitForContainerHealth(
        endpoint.url,
        endpoint.token,
        this.probeHealth,
        this.opts.healthTimeoutMs ?? 15_000,
        this.opts.healthPollIntervalMs ?? 400
      );
      if (!health.ok) {
        return {
          ok: false,
          message: `${endpoint.label} restarted, but Kiln did not answer within 15 seconds. Check ${runtimeLabel(cfg.runtime)} logs and try again.`,
        };
      }
      return { ok: true, message: `${endpoint.label} restarted.` };
    }

    // Update: preflight config & runtime, rebuild with fresh verified Kiln binary, recreate keeping data volume.
    if (!isValidVolumeName(cfg.dataVolume) || !isValidHostPort(cfg.hostPort) || !isValidImageRef(cfg.image)) {
      return {
        ok: false,
        message: `${endpoint.label} has invalid container settings and cannot be updated safely.`,
      };
    }
    const workspaceVolume = cfg.workspaceVolume ?? workspaceVolumeNameFor(cfg.containerName);
    if (cfg.workspaceHostPath) {
      const wsErr = validateExistingWorkspaceDir(cfg.workspaceHostPath);
      if (wsErr) return { ok: false, message: wsErr };
    } else if (!isValidVolumeName(workspaceVolume)) {
      return {
        ok: false,
        message: `${endpoint.label} has an invalid workspace volume name and cannot be updated safely.`,
      };
    }

    try {
      const runtimeStatus = await probeSingleRuntime(cfg.runtime, this.host, false, this.runner);
      if (!runtimeStatus.installed || !runtimeStatus.running) {
        return {
          ok: false,
          message: `${runtimeLabel(cfg.runtime)} is not running. Start ${runtimeLabel(cfg.runtime)} and try updating ${endpoint.label} again.`,
        };
      }

      const { imageTag, versionTag, platform } = await this.ensureImage(cfg.runtime, cfg.preset, true);

      const stopSpec = stopContainerCommand(cfg.runtime, cfg.containerName);
      await this.runner(stopSpec.file, stopSpec.args, { timeoutMs: 30_000 });
      const rmSpec = removeContainerCommand(cfg.runtime, cfg.containerName);
      const rmRes = await this.runner(rmSpec.file, rmSpec.args, { timeoutMs: 20_000 });
      if (rmRes.code !== 0 && !isNotFoundRuntimeError(rmRes)) {
        throw new Error(
          `Ember couldn’t replace ${cfg.containerName} in ${runtimeLabel(cfg.runtime)}. Check the runtime and try again.`
        );
      }

      const runArgs = {
        runtime: cfg.runtime,
        hostPlatform: this.host.platform,
        containerName: cfg.containerName,
        image: imageTag,
        hostPort: cfg.hostPort,
        dataVolume: cfg.dataVolume,
        workspaceHostPath: cfg.workspaceHostPath,
        workspaceReadOnly: cfg.workspaceReadOnly,
        workspaceVolume,
        cpus: cfg.cpus,
        memoryMb: cfg.memoryMb,
        lifetime: cfg.lifetime,
        rootless: runtimeStatus.rootless === true,
        platform,
      };
      const runSpec = runContainerCommand(runArgs);
      const runRes = await this.runner(runSpec.file, runSpec.args, { timeoutMs: 60_000 });
      if (runRes.code !== 0) {
        // Best-effort rollback to the previous image if the new image differs.
        if (cfg.image !== imageTag) {
          const rollbackSpec = runContainerCommand({ ...runArgs, image: cfg.image });
          await this.runner(rollbackSpec.file, rollbackSpec.args, { timeoutMs: 60_000 }).catch(() => {});
        }
        throw new Error(
          `Ember couldn’t recreate ${cfg.containerName} with updated image ${imageTag}. Check ${runtimeLabel(cfg.runtime)} and try again.`
        );
      }

      const health = await waitForContainerHealth(
        endpoint.url,
        endpoint.token,
        this.probeHealth,
        this.opts.healthTimeoutMs ?? 25_000,
        this.opts.healthPollIntervalMs ?? 400
      );
      if (!health.ok) {
        return {
          ok: false,
          message: `${endpoint.label} was recreated with ${imageTag}, but Kiln did not answer within 25 seconds. Check ${runtimeLabel(cfg.runtime)} logs and try again.`,
        };
      }

      const updatedEndpoint: PiEndpoint = {
        ...endpoint,
        container: {
          ...cfg,
          image: imageTag,
          kilnVersion: health.version ?? versionTag,
        },
      };
      return {
        ok: true,
        endpoint: updatedEndpoint,
        message: `${endpoint.label} updated to Kiln ${health.version ?? versionTag} while keeping its existing conversations and credentials.`,
      };
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : `Ember couldn’t update ${endpoint.label}.`,
      };
    }
  }

  async remove(endpoint: PiEndpoint, mode: RemoveContainerMode): Promise<{ ok: boolean; message: string }> {
    const cfg = endpoint.container;
    if (!cfg || mode === 'disconnect-only') {
      return { ok: true, message: `Disconnected ${endpoint.label} from Ember.` };
    }
    if (!isValidContainerName(cfg.containerName)) {
      return { ok: false, message: 'Invalid container name.' };
    }
    if (mode === 'delete-all') {
      if (!isValidVolumeName(cfg.dataVolume)) {
        return { ok: false, message: 'Invalid container data volume name.' };
      }
      if (cfg.workspaceVolume && !isValidVolumeName(cfg.workspaceVolume)) {
        return { ok: false, message: 'Invalid container workspace volume name.' };
      }
    }

    const stopSpec = stopContainerCommand(cfg.runtime, cfg.containerName);
    await this.runner(stopSpec.file, stopSpec.args, { timeoutMs: 20_000 });
    const rmSpec = removeContainerCommand(cfg.runtime, cfg.containerName);
    const rmRes = await this.runner(rmSpec.file, rmSpec.args, { timeoutMs: 20_000 });
    if (rmRes.code !== 0 && !isNotFoundRuntimeError(rmRes)) {
      return {
        ok: false,
        message: `Ember couldn’t remove ${endpoint.label} from ${runtimeLabel(cfg.runtime)}. Make sure ${runtimeLabel(cfg.runtime)} is running and try again.`,
      };
    }

    if (mode === 'delete-all') {
      const volSpec = removeVolumeCommand(cfg.runtime, cfg.dataVolume);
      const volRes = await this.runner(volSpec.file, volSpec.args, { timeoutMs: 20_000 });
      if (volRes.code !== 0 && !isNotFoundRuntimeError(volRes)) {
        return {
          ok: false,
          message: `Ember removed ${endpoint.label}, but couldn’t delete its data volume (${cfg.dataVolume}). Make sure ${runtimeLabel(cfg.runtime)} is running and try again.`,
        };
      }
      if (cfg.workspaceVolume) {
        const wsSpec = removeVolumeCommand(cfg.runtime, cfg.workspaceVolume);
        const wsRes = await this.runner(wsSpec.file, wsSpec.args, { timeoutMs: 20_000 });
        if (wsRes.code !== 0 && !isNotFoundRuntimeError(wsRes)) {
          return {
            ok: false,
            message: `Ember deleted ${endpoint.label}’s data volume, but couldn’t delete its workspace volume (${cfg.workspaceVolume}). Try again after checking ${runtimeLabel(cfg.runtime)}.`,
          };
        }
      }
      try {
        fs.rmSync(path.join(this.containersRoot(), cfg.containerName), { recursive: true, force: true });
      } catch {
        // ignore legacy directory cleanup errors
      }
      return { ok: true, message: `Removed ${endpoint.label} and deleted its container data.` };
    }

    return { ok: true, message: `Removed container ${endpoint.label} and kept its data volume (${cfg.dataVolume}).` };
  }

  async stopEmberLifetimeContainers(endpoints: readonly PiEndpoint[]): Promise<void> {
    const ephemeral = endpoints.filter(
      (endpoint) => endpoint.container?.lifetime === 'ember' && isValidContainerName(endpoint.container.containerName)
    );
    await Promise.all(
      ephemeral.map(async (endpoint) => {
        const cfg = endpoint.container!;
        const spec = stopContainerCommand(cfg.runtime, cfg.containerName, 4);
        await this.runner(spec.file, spec.args, { timeoutMs: 8_000 }).catch(() => {});
      })
    );
  }

  async startEmberLifetimeContainers(endpoints: readonly PiEndpoint[]): Promise<void> {
    const ephemeral = endpoints.filter(
      (endpoint) => endpoint.container?.lifetime === 'ember' && isValidContainerName(endpoint.container.containerName)
    );
    await Promise.all(
      ephemeral.map(async (endpoint) => {
        const cfg = endpoint.container!;
        const spec = startContainerCommand(cfg.runtime, cfg.containerName);
        await this.runner(spec.file, spec.args, { timeoutMs: 15_000 }).catch(() => {});
      })
    );
  }
}
