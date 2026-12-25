import { execFile, spawn } from 'node:child_process';
import * as os from 'node:os';
import type {
  ContainerCredentialPassthrough,
  ContainerEndpointConfig,
  ContainerLifetime,
  ContainerPreset,
  ContainerRuntimeKind,
} from './transport';

export type {
  ContainerCredentialPassthrough,
  ContainerEndpointConfig,
  ContainerLifetime,
  ContainerPreset,
  ContainerRuntimeKind,
};

export type ContainerPlatform = 'linux/amd64' | 'linux/arm64';

export type RuntimeProbeEntry = {
  runtime: ContainerRuntimeKind;
  label: string;
  recommended: boolean;
  installed: boolean;
  running: boolean;
  canStart: boolean;
  rootless?: boolean;
  version?: string;
  detail: string;
  installCommand?: string;
  startCommand?: string;
};

export type ContainerProbeResult = {
  platform: 'macos' | 'linux' | 'windows' | 'other';
  arch: 'arm64' | 'x64' | 'other';
  recommendedRuntime: ContainerRuntimeKind;
  runtimes: RuntimeProbeEntry[];
  readyRuntime: ContainerRuntimeKind | null;
  startableRuntime: ContainerRuntimeKind | null;
  availableCredentials: {
    providers: boolean;
    gitIdentity: boolean;
    ghToken: boolean;
  };
};

export type ExecSpec = {
  file: string;
  args: string[];
};

export type ContainerExecResult = {
  code: number | null;
  stdout: string;
  stderr: string;
  errorCode?: string;
};

export type ContainerCommandRunner = (
  file: string,
  args: string[],
  options?: { timeoutMs?: number; cwd?: string; input?: string | Buffer }
) => Promise<ContainerExecResult>;

export const CONTAINER_NAME_RE = /^ember-kiln-[a-z0-9][a-z0-9-]{0,39}$/;
export const DATA_VOLUME_RE = /^ember-kiln-[a-z0-9][a-z0-9-]{0,39}-data$/;
export const WORKSPACE_VOLUME_RE = /^ember-kiln-[a-z0-9][a-z0-9-]{0,39}-workspace$/;
export const VOLUME_NAME_RE = /^ember-kiln-[a-z0-9][a-z0-9-]{0,39}-(data|workspace)$/;
export const CONTAINER_IMAGE_RE = /^[a-z0-9][a-z0-9._/:@-]{0,199}$/i;
export const KILN_CONTAINER_PORT = 3002;
export const DEFAULT_CONTAINER_CPUS = 2;
export const DEFAULT_CONTAINER_MEMORY_MB = 2048;

const MAX_EXEC_OUTPUT_BYTES = 10 * 1024 * 1024;

const hasControlChars = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
};

/**
 * Decode command stdout/stderr buffers, handling Windows `wsl.exe` UTF-16LE diagnostics
 * (which contain interleaved NUL bytes when WSL itself errors before running Linux).
 */
export const decodeProcessOutput = (raw: Buffer | string | null | undefined, maybeUtf16 = false): string => {
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'string') {
    return maybeUtf16 ? raw.replaceAll('\0', '').replace(/^\ufeff/, '') : raw;
  }
  if (raw.length === 0) return '';
  if (maybeUtf16 && raw.includes(0)) {
    return raw.toString('utf16le').replaceAll('\0', '').replace(/^\ufeff/, '');
  }
  return raw.toString('utf8');
};

export const defaultContainerRunner: ContainerCommandRunner = (file, args, options = {}) =>
  new Promise((resolve) => {
    const maybeUtf16 = file.toLowerCase() === 'wsl.exe';
    const timeoutMs = options.timeoutMs ?? 60_000;

    if (options.input !== undefined) {
      const child = spawn(file, args, {
        cwd: options.cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let settled = false;
      let timedOut = false;

      const finish = (result: ContainerExecResult) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(result);
      };

      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              timedOut = true;
              try {
                child.kill('SIGTERM');
              } catch {
                // ignore
              }
              const stderrText = decodeProcessOutput(Buffer.concat(stderrChunks), maybeUtf16);
              finish({
                code: null,
                stdout: decodeProcessOutput(Buffer.concat(stdoutChunks), maybeUtf16),
                stderr: stderrText || 'Command timed out',
                errorCode: 'ETIMEDOUT',
              });
            }, timeoutMs)
          : null;

      child.stdout.on('data', (chunk: Buffer) => {
        if (stdoutBytes >= MAX_EXEC_OUTPUT_BYTES) return;
        const slice = chunk.subarray(0, MAX_EXEC_OUTPUT_BYTES - stdoutBytes);
        stdoutChunks.push(slice);
        stdoutBytes += slice.length;
      });
      child.stderr.on('data', (chunk: Buffer) => {
        if (stderrBytes >= MAX_EXEC_OUTPUT_BYTES) return;
        const slice = chunk.subarray(0, MAX_EXEC_OUTPUT_BYTES - stderrBytes);
        stderrChunks.push(slice);
        stderrBytes += slice.length;
      });
      child.on('error', (error: NodeJS.ErrnoException) => {
        finish({
          code: null,
          stdout: decodeProcessOutput(Buffer.concat(stdoutChunks), maybeUtf16),
          stderr: decodeProcessOutput(Buffer.concat(stderrChunks), maybeUtf16) || error.message,
          errorCode: error.code,
        });
      });
      child.on('close', (code) => {
        const stderrText = decodeProcessOutput(Buffer.concat(stderrChunks), maybeUtf16);
        finish({
          code: timedOut ? null : (code ?? 1),
          stdout: decodeProcessOutput(Buffer.concat(stdoutChunks), maybeUtf16),
          stderr: stderrText || (timedOut ? 'Command timed out' : ''),
          ...(timedOut ? { errorCode: 'ETIMEDOUT' } : {}),
        });
      });
      child.stdin.on('error', () => {
        // Ignore broken pipe if container exits early; close handler reports the real failure.
      });
      child.stdin.end(options.input);
      return;
    }

    execFile(
      file,
      args,
      {
        timeout: timeoutMs,
        cwd: options.cwd,
        maxBuffer: MAX_EXEC_OUTPUT_BYTES,
        encoding: 'buffer',
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const err = error as (NodeJS.ErrnoException & { code?: string | number; killed?: boolean }) | null;
        const stdoutText = decodeProcessOutput(stdout, maybeUtf16);
        const stderrText = decodeProcessOutput(stderr, maybeUtf16);
        if (!err) {
          resolve({ code: 0, stdout: stdoutText, stderr: stderrText });
          return;
        }
        const timedOut = err.killed === true;
        resolve({
          code: timedOut ? null : typeof err.code === 'number' ? err.code : 1,
          stdout: stdoutText,
          stderr: stderrText || (timedOut ? 'Command timed out' : err.message),
          errorCode: timedOut ? 'ETIMEDOUT' : typeof err.code === 'string' ? err.code : undefined,
        });
      }
    );
  });

export const isValidContainerName = (name: string): boolean => CONTAINER_NAME_RE.test(name);

export const isValidVolumeName = (name: string): boolean => VOLUME_NAME_RE.test(name);

export const isValidImageRef = (image: string): boolean =>
  typeof image === 'string' && !image.startsWith('-') && CONTAINER_IMAGE_RE.test(image);

export const isValidHostPort = (port: number): boolean =>
  Number.isInteger(port) && port >= 1024 && port <= 65_535;

export const isValidWorkspaceHostPath = (hostPath: string): boolean => {
  if (typeof hostPath !== 'string') return false;
  const trimmed = hostPath.trim();
  if (!trimmed || trimmed.length > 500) return false;
  if (trimmed.startsWith('-') || trimmed.includes(',') || hasControlChars(trimmed)) return false;

  // Absolute POSIX path: must not contain ':' (breaks `-v src:dest:mode`).
  if (trimmed.startsWith('/')) {
    return !trimmed.includes(':');
  }
  // Windows drive path (e.g. C:\Users\... or C:/Users/...): no additional ':' after drive letter.
  if (/^[A-Za-z]:[\\/]/.test(trimmed)) {
    return !trimmed.slice(2).includes(':');
  }
  // Windows WSL UNC path (e.g. \\wsl.localhost\Ubuntu\home\em\work or \\wsl$\Ubuntu\...)
  if (/^\\\\wsl(?:\.localhost|\$)\\[^\\/,:]+(?:\\|$)/i.test(trimmed)) {
    return !trimmed.includes(':');
  }
  return false;
};

export const slugifyContainerName = (label: string, suffix?: string): string => {
  const base = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28);
  const core = base || 'sandbox';
  const tail = suffix ? `-${suffix.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 6)}` : '';
  const name = `ember-kiln-${core}${tail}`.slice(0, 50).replace(/-+$/, '');
  return CONTAINER_NAME_RE.test(name) ? name : 'ember-kiln-sandbox';
};

export const dataVolumeNameFor = (containerName: string): string => `${containerName}-data`;
export const workspaceVolumeNameFor = (containerName: string): string => `${containerName}-workspace`;

export const windowsPathToWslPath = (winPath: string): string => {
  const trimmed = winPath.trim();
  const wslUnc = /^(?:\\\\|\/\/)wsl(?:\.localhost|\$)[\\/][^\\/]+(?:[\\/](.*))?$/i.exec(trimmed);
  if (wslUnc) {
    const rest = (wslUnc[1] ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    return rest ? `/${rest}` : '/';
  }
  const driveMatch = /^([A-Za-z]):(?:[\\/](.*))?$/.exec(trimmed);
  if (!driveMatch) return trimmed.replace(/\\/g, '/');
  const drive = driveMatch[1]!.toLowerCase();
  const rest = (driveMatch[2] ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  return rest ? `/mnt/${drive}/${rest}` : `/mnt/${drive}`;
};

export const runtimeLabel = (runtime: ContainerRuntimeKind): string => {
  switch (runtime) {
    case 'apple-container':
      return 'Apple container';
    case 'podman':
      return 'Podman';
    case 'wsl-podman':
      return 'Podman (WSL2)';
    case 'docker':
      return 'Docker';
  }
};

export type HostEnvironmentInfo = {
  platform: NodeJS.Platform;
  arch: string;
  darwinMajor?: number;
};

export const detectHostEnvironment = (
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  release: string = os.release()
): HostEnvironmentInfo => {
  const darwinMajor =
    platform === 'darwin' ? Number.parseInt(release.split('.')[0] ?? '', 10) || undefined : undefined;
  return { platform, arch, darwinMajor };
};

export const normalizeHostPlatform = (
  platform: NodeJS.Platform
): ContainerProbeResult['platform'] => {
  if (platform === 'darwin') return 'macos';
  if (platform === 'linux') return 'linux';
  if (platform === 'win32') return 'windows';
  return 'other';
};

export const normalizeHostArch = (arch: string): ContainerProbeResult['arch'] => {
  if (arch === 'arm64') return 'arm64';
  if (arch === 'x64') return 'x64';
  return 'other';
};

/**
 * Best-practice runtime ordering per OS:
 * - macOS 26+ (Darwin 25+) on Apple Silicon: Apple `container` -> Podman -> Docker
 * - Older macOS / Intel Mac: Podman -> Docker
 * - Linux: Rootless Podman -> Docker
 * - Windows PC: Podman (WSL2 machine) -> Podman inside WSL2 distro -> Docker
 */
export const preferredRuntimesForHost = (host: HostEnvironmentInfo): ContainerRuntimeKind[] => {
  if (host.platform === 'darwin') {
    if (host.arch === 'arm64' && (host.darwinMajor ?? 0) >= 25) {
      return ['apple-container', 'podman', 'docker'];
    }
    return ['podman', 'apple-container', 'docker'];
  }
  if (host.platform === 'win32') {
    return ['podman', 'wsl-podman', 'docker'];
  }
  return ['podman', 'docker'];
};

export const installCommandFor = (
  runtime: ContainerRuntimeKind,
  platform: ContainerProbeResult['platform']
): string => {
  if (runtime === 'apple-container') {
    return 'brew install container && container system start';
  }
  if (runtime === 'podman') {
    if (platform === 'macos') return 'brew install podman && podman machine init && podman machine start';
    if (platform === 'windows') {
      return 'winget install -e --id RedHat.Podman && podman machine init && podman machine start';
    }
    return 'sudo apt install -y podman  # or: sudo pacman -S podman / sudo dnf install -y podman';
  }
  if (runtime === 'wsl-podman') {
    return 'wsl -e sh -c "sudo apt update && sudo apt install -y podman"';
  }
  if (platform === 'macos') return 'brew install colima docker && colima start';
  if (platform === 'windows') return 'winget install -e --id Docker.DockerDesktop';
  return 'sudo apt install -y docker.io';
};

export const startRuntimeCommand = (runtime: ContainerRuntimeKind): ExecSpec | null => {
  if (runtime === 'apple-container') {
    return { file: 'container', args: ['system', 'start'] };
  }
  if (runtime === 'podman') {
    return { file: 'podman', args: ['machine', 'start'] };
  }
  return null;
};

const firstLine = (value: string): string =>
  value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean) ?? '';

const isMissingBinary = (res: ContainerExecResult): boolean =>
  res.errorCode === 'ENOENT' || /not found|not recognized/i.test(res.stderr);

export const probeSingleRuntime = async (
  runtime: ContainerRuntimeKind,
  host: HostEnvironmentInfo,
  recommended: boolean,
  runner: ContainerCommandRunner = defaultContainerRunner
): Promise<RuntimeProbeEntry> => {
  const platform = normalizeHostPlatform(host.platform);
  const installCommand = installCommandFor(runtime, platform);

  if (runtime === 'apple-container') {
    const ver = await runner('container', ['--version'], { timeoutMs: 8_000 });
    if (ver.code !== 0 || isMissingBinary(ver)) {
      return {
        runtime,
        label: runtimeLabel(runtime),
        recommended,
        installed: false,
        running: false,
        canStart: false,
        detail: 'Apple’s lightweight native macOS container runtime is not installed yet.',
        installCommand,
      };
    }
    const status = await runner('container', ['system', 'status'], { timeoutMs: 8_000 });
    const running = status.code === 0 && !/not running|stopped/i.test(`${status.stdout}\n${status.stderr}`);
    return {
      runtime,
      label: runtimeLabel(runtime),
      recommended,
      installed: true,
      running,
      canStart: !running,
      version: firstLine(ver.stdout) || undefined,
      detail: running
        ? 'Native Apple Virtualization micro-VMs ready.'
        : 'Apple container CLI is installed, but its background service is stopped.',
      startCommand: 'container system start',
    };
  }

  if (runtime === 'podman') {
    const ver = await runner('podman', ['--version'], { timeoutMs: 8_000 });
    if (ver.code !== 0 || isMissingBinary(ver)) {
      return {
        runtime,
        label: runtimeLabel(runtime),
        recommended,
        installed: false,
        running: false,
        canStart: false,
        detail:
          platform === 'linux'
            ? 'Rootless Podman is not installed on this computer.'
            : platform === 'windows'
              ? 'Podman (WSL2) is not installed on this PC.'
              : 'Podman is not installed on this Mac.',
        installCommand,
      };
    }
    const info = await runner('podman', ['info', '--format', '{{.Host.Security.Rootless}}'], {
      timeoutMs: 10_000,
    });
    const running = info.code === 0;
    const rootless = running && info.stdout.trim().toLowerCase() === 'true';
    const needsMachine = platform === 'macos' || platform === 'windows';
    return {
      runtime,
      label:
        platform === 'linux'
          ? rootless
            ? 'Podman (rootless)'
            : 'Podman'
          : platform === 'windows'
            ? 'Podman (WSL2)'
            : 'Podman',
      recommended,
      installed: true,
      running,
      canStart: !running && needsMachine,
      rootless,
      version: firstLine(ver.stdout) || undefined,
      detail: running
        ? platform === 'linux'
          ? rootless
            ? 'Daemonless rootless Podman is ready.'
            : 'Podman is running and ready.'
          : 'Podman machine is running and ready.'
        : needsMachine
          ? 'Podman is installed, but its lightweight Linux machine is stopped.'
          : 'Podman is installed but did not answer `podman info`. Check your user namespace configuration.',
      ...(needsMachine ? { startCommand: 'podman machine start' } : {}),
    };
  }

  if (runtime === 'wsl-podman') {
    const ver = await runner('wsl.exe', ['--', 'podman', '--version'], { timeoutMs: 10_000 });
    if (ver.code !== 0 || isMissingBinary(ver)) {
      return {
        runtime,
        label: runtimeLabel(runtime),
        recommended,
        installed: false,
        running: false,
        canStart: false,
        detail: 'Podman is not installed inside your default WSL2 Linux distribution.',
        installCommand,
      };
    }
    const info = await runner('wsl.exe', ['--', 'podman', 'info', '--format', '{{.Host.Security.Rootless}}'], {
      timeoutMs: 10_000,
    });
    const running = info.code === 0;
    const rootless = running && info.stdout.trim().toLowerCase() === 'true';
    return {
      runtime,
      label: runtimeLabel(runtime),
      recommended,
      installed: true,
      running,
      canStart: false,
      rootless,
      version: firstLine(ver.stdout) || undefined,
      detail: running
        ? 'Native Podman inside WSL2 is ready.'
        : 'Podman is installed inside WSL2, but `podman info` failed.',
    };
  }

  // Docker fallback
  const ver = await runner('docker', ['--version'], { timeoutMs: 8_000 });
  if (ver.code !== 0 || isMissingBinary(ver)) {
    return {
      runtime,
      label: runtimeLabel(runtime),
      recommended,
      installed: false,
      running: false,
      canStart: false,
      detail: 'Docker is not installed.',
      installCommand,
    };
  }
  const info = await runner('docker', ['info', '--format', '{{.ServerVersion}}'], { timeoutMs: 10_000 });
  const running = info.code === 0;
  return {
    runtime,
    label: runtimeLabel(runtime),
    recommended,
    installed: true,
    running,
    canStart: false,
    version: firstLine(ver.stdout) || undefined,
    detail: running
      ? 'Docker engine is running and ready.'
      : 'Docker CLI is installed, but the Docker daemon is not running.',
  };
};

/**
 * Entrypoint script baked into the Kiln container image.
 * Credentials are seeded directly into the named `/var/lib/kiln` volume via a one-shot stdin seed
 * container before boot, so no host secret directory is ever bind-mounted into the running container.
 */
export const CONTAINER_ENTRYPOINT_SCRIPT = `#!/usr/bin/env bash
set -euo pipefail

export HOME="/var/lib/kiln"
export HEARTH_HOME="/var/lib/kiln"
export EMBER_HOME="/var/lib/kiln"
export HEARTH_BIND="0.0.0.0"
export HEARTH_PORT="${KILN_CONTAINER_PORT}"
export HEARTH_WORKSPACE="/workspace"
export HEARTH_AUTORELOAD="0"
export DO_NOT_TRACK="1"
export BUN_ENABLE_CRASH_REPORTING="0"
export BUN_CRASH_REPORT_URL=""
export NODE_USE_SYSTEM_CA="1"

mkdir -p /var/lib/kiln /var/lib/kiln/.config/gh /workspace
chmod 700 /var/lib/kiln || true

if [ -f /var/lib/kiln/.config/gh/hosts.yml ] && command -v gh >/dev/null 2>&1; then
  gh auth setup-git >/dev/null 2>&1 || true
fi

exec /usr/local/bin/tinder serve \\
  --home /var/lib/kiln \\
  --port ${KILN_CONTAINER_PORT} \\
  --bind 0.0.0.0 \\
  --workspace /workspace
`;

/**
 * Generate a clean Containerfile for either the Developer (coding + research/data analysis:
 * bun, uv, gh, python3, nodejs, jq, sqlite3, poppler-utils, pandoc, ripgrep, fd-find) or
 * Minimal preset. Runs Kiln as a non-root `kiln` user (UID 1000).
 */
export const generateContainerfile = (
  preset: ContainerPreset,
  binaryFilename: string
): string => {
  const basePackages =
    preset === 'developer'
      ? [
          'bash',
          'ca-certificates',
          'curl',
          'file',
          'fd-find',
          'gh',
          'git',
          'jq',
          'nodejs',
          'npm',
          'pandoc',
          'poppler-utils',
          'procps',
          'python3',
          'python3-venv',
          'ripgrep',
          'sqlite3',
          'unzip',
          'xz-utils',
        ]
      : ['bash', 'ca-certificates', 'curl', 'git', 'jq', 'procps', 'ripgrep'];

  const devToolInstall =
    preset === 'developer'
      ? `
# Install uv (fast Python & data-analysis runner: uv run --with duckdb --with pandas ...) and bun
RUN curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/usr/local/bin UV_NO_MODIFY_PATH=1 sh \\
 && curl -fsSL https://bun.sh/install | env BUN_INSTALL=/usr/local bash \\
 && ln -sf /usr/bin/fdfind /usr/local/bin/fd \\
 && /usr/local/bin/bun --version \\
 && /usr/local/bin/uv --version
`
      : '';

  return `# Generated by Ember (${preset} preset)
FROM debian:bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \\
 && apt-get install -y --no-install-recommends ${basePackages.join(' ')} \\
 && rm -rf /var/lib/apt/lists/*
${devToolInstall}
RUN useradd --home-dir /var/lib/kiln --no-create-home --uid 1000 --shell /bin/bash kiln \\
 && mkdir -p /var/lib/kiln /workspace \\
 && chown -R kiln:kiln /var/lib/kiln /workspace

COPY ${binaryFilename} /usr/local/bin/tinder
COPY ember-container-entrypoint.sh /usr/local/bin/ember-container-entrypoint.sh
RUN chmod 0755 /usr/local/bin/tinder /usr/local/bin/ember-container-entrypoint.sh

USER kiln
WORKDIR /workspace
ENV HOME=/var/lib/kiln \\
    HEARTH_HOME=/var/lib/kiln \\
    EMBER_HOME=/var/lib/kiln \\
    HEARTH_BIND=0.0.0.0 \\
    HEARTH_PORT=${KILN_CONTAINER_PORT} \\
    HEARTH_WORKSPACE=/workspace \\
    HEARTH_AUTORELOAD=0 \\
    DO_NOT_TRACK=1 \\
    BUN_ENABLE_CRASH_REPORTING=0 \\
    BUN_CRASH_REPORT_URL="" \\
    NODE_USE_SYSTEM_CA=1 \\
    PATH="/usr/local/bin:/var/lib/kiln/.local/bin:/usr/bin:/bin"

EXPOSE ${KILN_CONTAINER_PORT}
ENTRYPOINT ["/usr/local/bin/ember-container-entrypoint.sh"]
`;
};

const wrapRuntimeExec = (runtime: ContainerRuntimeKind, args: string[]): ExecSpec => {
  if (runtime === 'apple-container') return { file: 'container', args };
  if (runtime === 'podman') return { file: 'podman', args };
  if (runtime === 'wsl-podman') return { file: 'wsl.exe', args: ['--', 'podman', ...args] };
  return { file: 'docker', args };
};

const mapHostPath = (runtime: ContainerRuntimeKind, hostPath: string): string =>
  runtime === 'wsl-podman' ? windowsPathToWslPath(hostPath) : hostPath;

const usesRootlessKeepId = (
  runtime: ContainerRuntimeKind,
  hostPlatform: NodeJS.Platform,
  rootless?: boolean
): boolean =>
  rootless === true &&
  ((runtime === 'podman' && hostPlatform === 'linux') || runtime === 'wsl-podman');

export const buildImageCommand = (
  runtime: ContainerRuntimeKind,
  imageTag: string,
  containerfilePath: string,
  contextDir: string,
  platform?: ContainerPlatform
): ExecSpec => {
  if (!isValidImageRef(imageTag)) {
    throw new Error(`Invalid container image tag: ${imageTag}`);
  }
  const args = ['build'];
  if (platform) {
    args.push('--platform', platform);
  }
  args.push(
    '-t',
    imageTag,
    '-f',
    mapHostPath(runtime, containerfilePath),
    mapHostPath(runtime, contextDir)
  );
  return wrapRuntimeExec(runtime, args);
};

export const imageExistsCommand = (runtime: ContainerRuntimeKind, imageTag: string): ExecSpec => {
  if (!isValidImageRef(imageTag)) {
    throw new Error(`Invalid container image tag: ${imageTag}`);
  }
  return wrapRuntimeExec(runtime, ['image', 'inspect', imageTag]);
};

export const ensureVolumeCommand = (runtime: ContainerRuntimeKind, volumeName: string): ExecSpec => {
  if (!isValidVolumeName(volumeName)) {
    throw new Error(`Invalid container volume name: ${volumeName}`);
  }
  return wrapRuntimeExec(runtime, ['volume', 'create', volumeName]);
};

export const inspectVolumeCommand = (runtime: ContainerRuntimeKind, volumeName: string): ExecSpec => {
  if (!isValidVolumeName(volumeName)) {
    throw new Error(`Invalid container volume name: ${volumeName}`);
  }
  return wrapRuntimeExec(runtime, ['volume', 'inspect', volumeName]);
};

export type SeedContainerVolumesInput = {
  runtime: ContainerRuntimeKind;
  hostPlatform: NodeJS.Platform;
  image: string;
  dataVolume: string;
  workspaceVolume?: string;
  rootless?: boolean;
  platform?: ContainerPlatform;
};

const buildSeedScript = (chownWorkspace: boolean): string =>
  [
    'set -eu',
    'mkdir -p /var/lib/kiln /var/lib/kiln/.config/gh /workspace',
    'while IFS=: read -r key mode b64; do',
    '  [ -n "$key" ] || continue',
    '  case "$key" in',
    '    hearth.token) dest="/var/lib/kiln/hearth.token" ;;',
    '    auth.json) dest="/var/lib/kiln/auth.json" ;;',
    '    custom-providers.json) dest="/var/lib/kiln/custom-providers.json" ;;',
    '    gitconfig) dest="/var/lib/kiln/.gitconfig" ;;',
    '    gh-hosts.yml) dest="/var/lib/kiln/.config/gh/hosts.yml" ;;',
    '    *) exit 2 ;;',
    '  esac',
    '  if [ ! -f "$dest" ]; then',
    '    umask 077',
    '    printf "%s" "$b64" | base64 -d > "$dest"',
    '    chmod "$mode" "$dest"',
    '  fi',
    'done',
    'chown -R 1000:1000 /var/lib/kiln',
    'chmod 700 /var/lib/kiln',
    ...(chownWorkspace ? ['chown 1000:1000 /workspace'] : []),
  ].join('\n');

/**
 * One-shot ephemeral container that initializes volume ownership (`1000:1000`) and streams seed
 * credentials over stdin directly into `/var/lib/kiln` without ever writing plaintext secrets to
 * host disk or leaving a permanent `/run/ember-seed` mount on the long-lived container.
 */
export const seedContainerVolumesCommand = (input: SeedContainerVolumesInput): ExecSpec => {
  if (!isValidImageRef(input.image)) {
    throw new Error(`Invalid container image: ${input.image}`);
  }
  if (!isValidVolumeName(input.dataVolume)) {
    throw new Error(`Invalid data volume name: ${input.dataVolume}`);
  }
  if (input.workspaceVolume && !isValidVolumeName(input.workspaceVolume)) {
    throw new Error(`Invalid workspace volume name: ${input.workspaceVolume}`);
  }

  const args: string[] = ['run', '--rm', '-i', '--user', '0:0'];
  if (input.platform) {
    args.push('--platform', input.platform);
  }
  if (usesRootlessKeepId(input.runtime, input.hostPlatform, input.rootless)) {
    args.push('--userns=keep-id:uid=1000,gid=1000');
  }
  args.push('-v', `${input.dataVolume}:/var/lib/kiln`);
  if (input.workspaceVolume) {
    args.push('-v', `${input.workspaceVolume}:/workspace`);
  }
  args.push('--entrypoint', '/bin/sh', input.image, '-c', buildSeedScript(Boolean(input.workspaceVolume)));
  return wrapRuntimeExec(input.runtime, args);
};

export type RunContainerArgsInput = {
  runtime: ContainerRuntimeKind;
  hostPlatform: NodeJS.Platform;
  containerName: string;
  image: string;
  hostPort: number;
  dataVolume: string;
  workspaceHostPath?: string;
  workspaceReadOnly?: boolean;
  workspaceVolume: string;
  cpus: number;
  memoryMb: number;
  lifetime?: ContainerLifetime;
  rootless?: boolean;
  platform?: ContainerPlatform;
};

export const runContainerCommand = (input: RunContainerArgsInput): ExecSpec => {
  if (!isValidContainerName(input.containerName)) {
    throw new Error(`Invalid container name: ${input.containerName}`);
  }
  if (!isValidImageRef(input.image)) {
    throw new Error(`Invalid container image: ${input.image}`);
  }
  if (!isValidHostPort(input.hostPort)) {
    throw new Error(`Invalid container host port: ${input.hostPort}`);
  }
  if (!isValidVolumeName(input.dataVolume)) {
    throw new Error(`Invalid data volume name: ${input.dataVolume}`);
  }
  if (input.workspaceHostPath) {
    if (!isValidWorkspaceHostPath(input.workspaceHostPath)) {
      throw new Error(`Invalid workspace host path: ${input.workspaceHostPath}`);
    }
  } else if (!isValidVolumeName(input.workspaceVolume)) {
    throw new Error(`Invalid workspace volume name: ${input.workspaceVolume}`);
  }

  const cpus = Math.max(1, Math.min(32, Math.round(input.cpus)));
  const memoryMb = Math.max(512, Math.min(65_536, Math.round(input.memoryMb)));
  const publishSpec = `127.0.0.1:${input.hostPort}:${KILN_CONTAINER_PORT}`;

  const args: string[] = ['run', '-d', '--name', input.containerName];
  if (input.platform) {
    args.push('--platform', input.platform);
  }

  if (input.runtime === 'apple-container') {
    args.push('--cpus', String(cpus), '--memory', `${memoryMb}m`, '--publish', publishSpec);
  } else {
    if (usesRootlessKeepId(input.runtime, input.hostPlatform, input.rootless)) {
      args.push('--userns=keep-id:uid=1000,gid=1000');
    }
    if (input.lifetime === 'persistent') {
      args.push('--restart=unless-stopped');
    }
    args.push(
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges:true',
      '--cpus',
      String(cpus),
      '--memory',
      `${memoryMb}m`,
      '-p',
      publishSpec
    );
  }

  args.push('-v', `${input.dataVolume}:/var/lib/kiln`);

  if (input.workspaceHostPath) {
    const mode = input.workspaceReadOnly ? ':ro' : '';
    args.push('-v', `${mapHostPath(input.runtime, input.workspaceHostPath)}:/workspace${mode}`);
  } else {
    args.push('-v', `${input.workspaceVolume}:/workspace`);
  }

  args.push(input.image);
  return wrapRuntimeExec(input.runtime, args);
};

export const startContainerCommand = (runtime: ContainerRuntimeKind, containerName: string): ExecSpec => {
  if (!isValidContainerName(containerName)) throw new Error(`Invalid container name: ${containerName}`);
  return wrapRuntimeExec(runtime, ['start', containerName]);
};

export const stopContainerCommand = (
  runtime: ContainerRuntimeKind,
  containerName: string,
  timeoutSec?: number
): ExecSpec => {
  if (!isValidContainerName(containerName)) throw new Error(`Invalid container name: ${containerName}`);
  if (timeoutSec !== undefined && Number.isInteger(timeoutSec) && timeoutSec >= 0) {
    return wrapRuntimeExec(runtime, ['stop', '-t', String(timeoutSec), containerName]);
  }
  return wrapRuntimeExec(runtime, ['stop', containerName]);
};

export const removeContainerCommand = (runtime: ContainerRuntimeKind, containerName: string): ExecSpec => {
  if (!isValidContainerName(containerName)) throw new Error(`Invalid container name: ${containerName}`);
  if (runtime === 'apple-container') {
    return wrapRuntimeExec(runtime, ['rm', '--force', containerName]);
  }
  return wrapRuntimeExec(runtime, ['rm', '-f', containerName]);
};

export const removeVolumeCommand = (runtime: ContainerRuntimeKind, volumeName: string): ExecSpec => {
  if (!isValidVolumeName(volumeName)) {
    throw new Error(`Invalid container volume name: ${volumeName}`);
  }
  return wrapRuntimeExec(runtime, ['volume', 'rm', volumeName]);
};

export const inspectContainerCommand = (runtime: ContainerRuntimeKind, containerName: string): ExecSpec => {
  if (!isValidContainerName(containerName)) throw new Error(`Invalid container name: ${containerName}`);
  return wrapRuntimeExec(runtime, ['inspect', containerName]);
};
