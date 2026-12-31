import { afterEach, describe, expect, test } from 'bun:test';
import { createHash, createHmac } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ContainerManager,
  defaultProbeHealth,
  extractSafeGitIdentity,
  formatCopiedCredentialsNote,
} from '../electron/containerManager';
import type { ContainerCommandRunner } from '../electron/containerRuntime';
import type { PiEndpoint } from '../electron/transport';

const decodeSeedPayload = (input: string | Buffer | undefined): Record<string, { mode: string; content: string }> => {
  const out: Record<string, { mode: string; content: string }> = {};
  if (!input) return out;
  const text = Buffer.isBuffer(input) ? input.toString('utf8') : input;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const first = line.indexOf(':');
    const second = line.indexOf(':', first + 1);
    const key = line.slice(0, first);
    const mode = line.slice(first + 1, second);
    const b64 = line.slice(second + 1);
    out[key] = { mode, content: Buffer.from(b64, 'base64').toString('utf8') };
  }
  return out;
};

describe('ContainerManager lifecycle, security & credential seeding', () => {
  const tempDirs: string[] = [];

  const mkTmpDir = (prefix = 'ember-container-mgr-'): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  };

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('extractSafeGitIdentity reads only [user] name/email and strips inline comments safely', () => {
    const raw = `
[credential]
  helper = store
[user "work"]
  name = Should Ignore
[user] # primary identity
  name = "Em #1 Example" ; trailing comment
  email = em@example.com # work email
[url "https://secret-token@github.com/"]
  insteadOf = https://github.com/
`;
    expect(extractSafeGitIdentity(raw)).toEqual({
      name: 'Em #1 Example',
      email: 'em@example.com',
    });
  });

  test('defaultProbeHealth enforces S3 challenge-response HMAC, redirect:error, and service=hearth', async () => {
    const token = 'apple-venison-rainbow-copper';
    const seenAuthHeaders: Array<string | null> = [];
    const seenRedirects: Array<string | undefined> = [];

    // 1. Wrong HMAC proof -> Bearer token is NEVER transmitted.
    const badFetch = (async (url: string, init?: RequestInit) => {
      seenRedirects.push(init?.redirect);
      const headers = new Headers(init?.headers);
      seenAuthHeaders.push(headers.get('authorization'));
      if (url.includes('/health/challenge')) {
        return new Response(JSON.stringify({ service: 'hearth', proof: '0'.repeat(64) }), { status: 200 });
      }
      return new Response(JSON.stringify({ service: 'hearth', version: '1.27.0' }), { status: 200 });
    }) as unknown as typeof fetch;

    expect(await defaultProbeHealth('http://127.0.0.1:41234', token, badFetch)).toEqual({ ok: false });
    expect(seenAuthHeaders).toEqual([null]);
    expect(seenRedirects).toEqual(['error']);

    // 2. Valid HMAC proof + non-hearth /health response -> rejected.
    const spoofedHealthFetch = (async (url: string) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/health/challenge') {
        const nonce = parsed.searchParams.get('nonce') ?? '';
        const proof = createHmac('sha256', token).update(`kiln-health:${nonce}`).digest('hex');
        return new Response(JSON.stringify({ service: 'hearth', proof }), { status: 200 });
      }
      return new Response('<html>not kiln</html>', { status: 200 });
    }) as unknown as typeof fetch;
    expect(await defaultProbeHealth('http://127.0.0.1:41234', token, spoofedHealthFetch)).toEqual({ ok: false });

    // 3. Valid HMAC proof + valid hearth /health -> succeeds with version.
    const goodFetch = (async (url: string, init?: RequestInit) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/health/challenge') {
        const nonce = parsed.searchParams.get('nonce') ?? '';
        const proof = createHmac('sha256', token).update(`kiln-health:${nonce}`).digest('hex');
        return new Response(JSON.stringify({ service: 'hearth', proof }), { status: 200 });
      }
      expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${token}`);
      expect(init?.redirect).toBe('error');
      return new Response(JSON.stringify({ service: 'hearth', version: '1.27.0' }), { status: 200 });
    }) as unknown as typeof fetch;
    expect(await defaultProbeHealth('http://127.0.0.1:41234', token, goodFetch)).toEqual({
      ok: true,
      version: '1.27.0',
    });
  });

  test('creates container with SHA256SUMS-linux.txt, stdin credential seeding (no host seed files), update, and remove', async () => {
    const tmpHome = mkTmpDir();
    fs.writeFileSync(path.join(tmpHome, 'auth.json'), JSON.stringify({ anthropic: { type: 'api_key', key: 'sk-test' } }));
    fs.writeFileSync(path.join(tmpHome, 'custom-providers.json'), JSON.stringify([{ id: 'custom-1' }]));

    const fakeBinaryV1 = new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x01, 0x02, 0x03, 0x04]);
    const shaV1 = createHash('sha256').update(fakeBinaryV1).digest('hex');
    const fakeBinaryV2 = new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x09, 0x08, 0x07, 0x06]);
    const shaV2 = createHash('sha256').update(fakeBinaryV2).digest('hex');

    let currentBinary = fakeBinaryV1;
    let currentSha = shaV1;
    let manifestFetches = 0;

    const commands: Array<{ file: string; args: string[]; input?: string | Buffer }> = [];
    const createdContainers = new Set<string>();
    const createdVolumes = new Set<string>();

    const runner: ContainerCommandRunner = async (file, args, options) => {
      commands.push({ file, args, input: options?.input });
      if (file === 'gh' && args[0] === 'auth' && args[1] === 'status') {
        return { code: 0, stdout: 'Logged in to github.com\n', stderr: '' };
      }
      if (file === 'gh' && args[0] === 'auth' && args[1] === 'token') {
        return { code: 0, stdout: 'gho_secret_token_123456\n', stderr: '' };
      }
      if (file === 'podman' && args[0] === '--version') return { code: 0, stdout: 'podman version 5.4.0\n', stderr: '' };
      if (file === 'podman' && args[0] === 'info') return { code: 0, stdout: 'true\n', stderr: '' };
      if (file === 'podman' && args[0] === 'image' && args[1] === 'inspect') {
        return { code: 1, stdout: '', stderr: 'missing' };
      }
      if (file === 'podman' && args[0] === 'inspect') {
        return createdContainers.has(args[1]!) ? { code: 0, stdout: '[{"Id":"1"}]', stderr: '' } : { code: 1, stdout: '', stderr: 'no such container' };
      }
      if (file === 'podman' && args[0] === 'volume' && args[1] === 'inspect') {
        return createdVolumes.has(args[2]!) ? { code: 0, stdout: '[{"Name":"v"}]', stderr: '' } : { code: 1, stdout: '', stderr: 'no such volume' };
      }
      if (file === 'podman' && args[0] === 'volume' && args[1] === 'create') {
        createdVolumes.add(args[2]!);
        return { code: 0, stdout: args[2]!, stderr: '' };
      }
      if (file === 'podman' && args[0] === 'volume' && args[1] === 'rm') {
        createdVolumes.delete(args[2]!);
        return { code: 0, stdout: args[2]!, stderr: '' };
      }
      if (file === 'podman' && args[0] === 'run' && args.includes('--name')) {
        const name = args[args.indexOf('--name') + 1]!;
        createdContainers.add(name);
        return { code: 0, stdout: 'container-id-123\n', stderr: '' };
      }
      if (file === 'podman' && args[0] === 'rm') {
        createdContainers.delete(args[args.length - 1]!);
        return { code: 0, stdout: '', stderr: '' };
      }
      if (file === 'podman') return { code: 0, stdout: '', stderr: '' };
      return { code: 1, stdout: '', stderr: 'not found', errorCode: 'ENOENT' };
    };

    const fetchImpl = (async (url: string) => {
      if (url.endsWith('/SHA256SUMS-linux.txt')) {
        manifestFetches += 1;
        return new Response(`${currentSha}  tinder-linux-x64\n`, { status: 200 });
      }
      if (url.endsWith('/tinder-linux-x64')) {
        return new Response(currentBinary, { status: 200 });
      }
      return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;

    const userHome = mkTmpDir('ember-user-home-');
    const expectedDefaultWorkspace = path.join(userHome, 'ember-workspace');

    let portSeq = 45123;
    const manager = new ContainerManager({
      emberHome: tmpHome,
      homeDir: userHome,
      appVersion: '1.27.0',
      host: { platform: 'linux', arch: 'x64' },
      runner,
      fetchImpl,
      allocatePort: async () => portSeq++,
      probeHealth: async () => ({ ok: true, version: '1.27.0' }),
      healthTimeoutMs: 50,
      healthPollIntervalMs: 10,
    });

    // Probe must check `gh auth status`, NEVER `gh auth token`.
    const probed = await manager.probe();
    expect(probed.availableCredentials.ghToken).toBe(true);
    expect(commands.some((c) => c.file === 'gh' && c.args[1] === 'status')).toBe(true);
    expect(commands.some((c) => c.file === 'gh' && c.args[1] === 'token')).toBe(false);

    // 1. Create WITH provider + ghToken passthrough enabled.
    const created = await manager.create(
      {
        label: 'Research Box',
        preset: 'developer',
        passthrough: { providers: true, gitIdentity: false, ghToken: true },
      },
      []
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.endpoint.url).toBe('http://127.0.0.1:45123');
    expect(created.endpoint.container?.containerName).toBe('ember-kiln-research-box');
    expect(created.endpoint.container?.workspaceHostPath).toBe(expectedDefaultWorkspace);
    expect(created.endpoint.container?.workspaceVolume).toBeUndefined();
    expect(fs.statSync(expectedDefaultWorkspace).isDirectory()).toBe(true);
    expect(created.seededCredentials).toEqual(['AI provider logins', 'GitHub CLI login']);
    expect(created.message).toMatch(
      /Ember found \d+ AI providers? and your GitHub CLI login, and copied them to your container to help you get set up faster\./
    );

    // Verify stdin seed container carried hearth.token, auth.json, custom-providers.json, and quoted gh-hosts.yml.
    const seedCmd = commands.find((c) => c.file === 'podman' && c.args.includes('--rm') && c.args.includes('-i'));
    expect(seedCmd).toBeDefined();
    const seededFiles = decodeSeedPayload(seedCmd?.input);
    expect(seededFiles['hearth.token']?.content.trim()).toBe(created.endpoint.token);
    expect(seededFiles['auth.json']?.content).toContain('sk-test');
    expect(seededFiles['custom-providers.json']?.content).toContain('custom-1');
    expect(seededFiles['gh-hosts.yml']?.content).toContain('oauth_token: "gho_secret_token_123456"');

    // Zero host seed files or directories were written!
    expect(fs.existsSync(path.join(tmpHome, 'containers'))).toBe(false);

    // Long-lived container does NOT mount /run/ember-seed, and bind-mounts ~/ember-workspace at /workspace.
    const runCmd = commands.find((c) => c.file === 'podman' && c.args.includes('--name'));
    expect(runCmd?.args.some((a) => a.includes('/run/ember-seed'))).toBe(false);
    expect(runCmd?.args).toContain(`${expectedDefaultWorkspace}:/workspace`);

    // 2. Collision with existing container/volume produces a unique suffixed name.
    const second = await manager.create(
      {
        label: 'Research Box',
        preset: 'minimal',
        passthrough: { providers: false, gitIdentity: false, ghToken: false },
      },
      [] // Even if disconnected from settings, runtime collision detection avoids reusing the name/volume!
    );
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.endpoint.container?.containerName).not.toBe('ember-kiln-research-box');
    expect(second.endpoint.container?.containerName.startsWith('ember-kiln-research-box-')).toBe(true);

    // 3. Update bypasses stale binary cache (re-fetches SHA256SUMS-linux.txt + new binary) and preserves settings.
    currentBinary = fakeBinaryV2;
    currentSha = shaV2;
    const beforeManifestCount = manifestFetches;
    const updated = await manager.performAction(created.endpoint, 'update');
    expect(updated.ok).toBe(true);
    expect(manifestFetches).toBe(beforeManifestCount + 1);
    expect(updated.endpoint?.container?.dataVolume).toBe(created.endpoint.container?.dataVolume);
    expect(updated.endpoint?.container?.hostPort).toBe(created.endpoint.container?.hostPort);

    // 4. Remove modes: disconnect-only does not call podman; remove-container keeps volume; delete-all removes volumes.
    const beforeDisconnect = commands.length;
    const disconnected = await manager.remove(second.endpoint, 'disconnect-only');
    expect(disconnected.ok).toBe(true);
    expect(commands.length).toBe(beforeDisconnect);

    const removedKeepData = await manager.remove(second.endpoint, 'remove-container');
    expect(removedKeepData.ok).toBe(true);
    expect(createdVolumes.has(second.endpoint.container!.dataVolume)).toBe(true);

    const removedAll = await manager.remove(created.endpoint, 'delete-all');
    expect(removedAll.ok).toBe(true);
    expect(createdVolumes.has(created.endpoint.container!.dataVolume)).toBe(false);
    // Deleting the container must never delete the user's ~/ember-workspace host folder.
    expect(fs.existsSync(expectedDefaultWorkspace)).toBe(true);
  });

  test('arm64 host falls back to tinder-linux-x64 with --platform linux/amd64 when arm64 asset is absent', async () => {
    const tmpHome = mkTmpDir();
    const fakeX64 = new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x64]);
    const sha = createHash('sha256').update(fakeX64).digest('hex');

    const commands: Array<{ file: string; args: string[] }> = [];
    const runner: ContainerCommandRunner = async (file, args) => {
      commands.push({ file, args });
      if (file === 'container' && args[0] === '--version') return { code: 0, stdout: 'container 0.9.0\n', stderr: '' };
      if (file === 'container' && args[0] === 'system' && args[1] === 'status') {
        return { code: 0, stdout: 'apiserver is running\n', stderr: '' };
      }
      if (file === 'container' && (args[0] === 'inspect' || (args[0] === 'image' && args[1] === 'inspect') || (args[0] === 'volume' && args[1] === 'inspect'))) {
        return { code: 1, stdout: '', stderr: 'not found' };
      }
      if (file === 'container') return { code: 0, stdout: '', stderr: '' };
      return { code: 1, stdout: '', stderr: 'not found', errorCode: 'ENOENT' };
    };

    const fetchImpl = (async (url: string) => {
      if (url.endsWith('/SHA256SUMS-linux.txt')) return new Response(`${sha}  tinder-linux-x64\n`, { status: 200 });
      if (url.endsWith('/tinder-linux-x64')) return new Response(fakeX64, { status: 200 });
      return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;

    const manager = new ContainerManager({
      emberHome: tmpHome,
      homeDir: tmpHome,
      appVersion: '1.27.0',
      host: { platform: 'darwin', arch: 'arm64', darwinMajor: 25 },
      runner,
      fetchImpl,
      allocatePort: async () => 46001,
      probeHealth: async () => ({ ok: true, version: '1.27.0' }),
    });

    const created = await manager.create({ label: 'Mac Box', preset: 'minimal' }, []);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.endpoint.container?.image).toBe('ember-kiln-minimal-amd64:1.27.0-browser1');
    expect(created.endpoint.container?.memoryMb).toBe(4096);

    const buildCmd = commands.find((c) => c.file === 'container' && c.args[0] === 'build');
    const seedCmd = commands.find((c) => c.file === 'container' && c.args.includes('--rm'));
    const runCmd = commands.find((c) => c.file === 'container' && c.args.includes('--name'));
    expect(buildCmd?.args).toContain('--platform');
    expect(buildCmd?.args).toContain('linux/amd64');
    expect(seedCmd?.args).toContain('--platform');
    expect(seedCmd?.args).toContain('linux/amd64');
    expect(runCmd?.args).toContain('--platform');
    expect(runCmd?.args).toContain('linux/amd64');
  });

  test('downloads the Kiln matching the app version, falling back to latest when the tag is unpublished', async () => {
    const tmpHome = mkTmpDir();
    const fakeX64 = new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x77]);
    const sha = createHash('sha256').update(fakeX64).digest('hex');

    const runner: ContainerCommandRunner = async (file, args) => {
      if (file === 'podman' && args[0] === '--version') return { code: 0, stdout: 'podman version 5.4.0\n', stderr: '' };
      if (file === 'podman' && args[0] === 'info') return { code: 0, stdout: 'true\n', stderr: '' };
      if (file === 'podman' && (args[0] === 'inspect' || (args[0] === 'image' && args[1] === 'inspect') || (args[0] === 'volume' && args[1] === 'inspect'))) {
        return { code: 1, stdout: '', stderr: 'not found' };
      }
      if (file === 'podman') return { code: 0, stdout: '', stderr: '' };
      return { code: 1, stdout: '', stderr: 'not found', errorCode: 'ENOENT' };
    };

    const fetchedUrls: string[] = [];
    // The pinned v1.27.0 tag serves nothing (a release being prepared); latest serves the manifest.
    const fetchImpl = (async (url: string) => {
      fetchedUrls.push(String(url));
      if (url.includes('/download/v1.27.0/')) return new Response('not found', { status: 404 });
      if (url.endsWith('/SHA256SUMS-linux.txt')) return new Response(`${sha}  tinder-linux-x64\n`, { status: 200 });
      if (url.endsWith('/tinder-linux-x64')) return new Response(fakeX64, { status: 200 });
      return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;

    const manager = new ContainerManager({
      emberHome: tmpHome,
      homeDir: tmpHome,
      appVersion: '1.27.0',
      host: { platform: 'linux', arch: 'x64' },
      runner,
      fetchImpl,
      allocatePort: async () => 46002,
      probeHealth: async () => ({ ok: true, version: '1.27.0' }),
    });

    const created = await manager.create({ label: 'Pinned Box', preset: 'minimal' }, []);
    expect(created.ok).toBe(true);

    // The pinned tag was tried first; when it answered 404 the walk fell back to the latest release.
    const manifestFetches = fetchedUrls.filter((url) => url.endsWith('/SHA256SUMS-linux.txt'));
    expect(manifestFetches[0]).toContain('/download/v1.27.0/');
    expect(manifestFetches[1]).toContain('/latest/download/');
    expect(fetchedUrls.find((url) => url.endsWith('/tinder-linux-x64'))).toContain('/latest/download/');
  });

  test('refuses SHA-256 mismatch, non-HTTPS releaseBaseUrl, oversized downloads, and non-directory workspace', async () => {
    const tmpHome = mkTmpDir();
    const regularFile = path.join(tmpHome, 'not-a-dir.txt');
    fs.writeFileSync(regularFile, 'hello');

    const okRunner: ContainerCommandRunner = async (file, args) => {
      if (file === 'podman' && args[0] === '--version') return { code: 0, stdout: 'podman 5.4.0\n', stderr: '' };
      if (file === 'podman' && args[0] === 'info') return { code: 0, stdout: 'true\n', stderr: '' };
      return { code: 1, stdout: '', stderr: 'not found' };
    };

    // 1. Regular file workspace path rejected.
    const fileMgr = new ContainerManager({
      emberHome: tmpHome,
      homeDir: tmpHome,
      appVersion: '1.27.0',
      host: { platform: 'linux', arch: 'x64' },
      runner: okRunner,
      fetchImpl: (async () => new Response('not found', { status: 404 })) as unknown as typeof fetch,
    });
    const fileRes = await fileMgr.create({ label: 'Bad WS', workspaceHostPath: regularFile }, []);
    expect(fileRes.ok).toBe(false);
    if (!fileRes.ok) expect(fileRes.message).toContain('file, not a folder');

    // 1b. Default ~/ember-workspace blocked by an existing regular file gives actionable guidance.
    const blockedHome = mkTmpDir('ember-blocked-home-');
    const blockingFile = path.join(blockedHome, 'ember-workspace');
    fs.writeFileSync(blockingFile, 'occupied');
    const blockedMgr = new ContainerManager({
      emberHome: tmpHome,
      homeDir: blockedHome,
      appVersion: '1.27.0',
      host: { platform: 'linux', arch: 'x64' },
      runner: okRunner,
      fetchImpl: (async () => new Response('not found', { status: 404 })) as unknown as typeof fetch,
    });
    const blockedRes = await blockedMgr.create({ label: 'Blocked Default' }, []);
    expect(blockedRes.ok).toBe(false);
    if (!blockedRes.ok) {
      expect(blockedRes.message).toContain(blockingFile);
      expect(blockedRes.message).toContain('Special Folder');
    }

    // 2. Non-HTTPS non-loopback releaseBaseUrl rejected.
    const httpMgr = new ContainerManager({
      emberHome: tmpHome,
      homeDir: tmpHome,
      appVersion: '1.27.0',
      releaseBaseUrl: 'http://example.com/releases',
      host: { platform: 'linux', arch: 'x64' },
      runner: okRunner,
      fetchImpl: (async () => new Response('ok', { status: 200 })) as unknown as typeof fetch,
    });
    const httpRes = await httpMgr.create({ label: 'Insecure' }, []);
    expect(httpRes.ok).toBe(false);
    if (!httpRes.ok) expect(httpRes.message).toContain('HTTPS');

    // 3. SHA-256 mismatch refused.
    const badShaMgr = new ContainerManager({
      emberHome: tmpHome,
      homeDir: tmpHome,
      appVersion: '1.27.0',
      host: { platform: 'linux', arch: 'x64' },
      runner: okRunner,
      fetchImpl: (async (url: string) => {
        if (url.endsWith('/SHA256SUMS-linux.txt')) return new Response(`${'a'.repeat(64)}  tinder-linux-x64\n`, { status: 200 });
        return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
      }) as unknown as typeof fetch,
    });
    const badShaRes = await badShaMgr.create({ label: 'Tampered' }, []);
    expect(badShaRes.ok).toBe(false);
    if (!badShaRes.ok) expect(badShaRes.message).toContain('Checksum verification failed');

    // 4. Oversized binary rejected via Content-Length.
    const hugeMgr = new ContainerManager({
      emberHome: tmpHome,
      homeDir: tmpHome,
      appVersion: '1.27.0',
      host: { platform: 'linux', arch: 'x64' },
      runner: okRunner,
      fetchImpl: (async (url: string) => {
        if (url.endsWith('/SHA256SUMS-linux.txt')) return new Response(`${'a'.repeat(64)}  tinder-linux-x64\n`, { status: 200 });
        return new Response(new Uint8Array([1]), {
          status: 200,
          headers: { 'content-length': String(300 * 1024 * 1024) },
        });
      }) as unknown as typeof fetch,
    });
    const hugeRes = await hugeMgr.create({ label: 'Oversized' }, []);
    expect(hugeRes.ok).toBe(false);
    if (!hugeRes.ok) expect(hugeRes.message).toContain('size limit');
  });

  test('rolls back container and volumes on health failure, and reports truthful errors in start/restart/update/remove', async () => {
    const tmpHome = mkTmpDir();
    const bundled = path.join(tmpHome, 'kiln');
    fs.writeFileSync(bundled, new Uint8Array([0x7f, 0x45, 0x4c, 0x46]));

    const commands: Array<{ file: string; args: string[] }> = [];
    let removeShouldFail = false;

    const runner: ContainerCommandRunner = async (file, args) => {
      commands.push({ file, args });
      if (file === 'podman' && args[0] === '--version') return { code: 0, stdout: 'podman 5.4.0\n', stderr: '' };
      if (file === 'podman' && args[0] === 'info') return { code: 0, stdout: 'true\n', stderr: '' };
      if (file === 'podman' && args[0] === 'image' && args[1] === 'inspect') return { code: 0, stdout: '[{"Id":"img"}]', stderr: '' };
      if (file === 'podman' && (args[0] === 'inspect' || (args[0] === 'volume' && args[1] === 'inspect'))) {
        return { code: 1, stdout: '', stderr: 'not found' };
      }
      if (file === 'podman' && args[0] === 'rm' && removeShouldFail) {
        return { code: 1, stdout: '', stderr: 'Cannot connect to Podman daemon' };
      }
      if (file === 'podman') return { code: 0, stdout: '', stderr: '' };
      return { code: 1, stdout: '', stderr: 'not found', errorCode: 'ENOENT' };
    };

    const manager = new ContainerManager({
      emberHome: tmpHome,
      homeDir: tmpHome,
      appVersion: '1.27.0',
      bundledLinuxBinaryPath: bundled,
      bundledLinuxBinaryArch: 'x64',
      host: { platform: 'linux', arch: 'x64' },
      runner,
      allocatePort: async () => 47111,
      probeHealth: async () => ({ ok: false }),
      healthTimeoutMs: 25,
      healthPollIntervalMs: 10,
    });

    // 1. Health check timeout rolls back the created container AND data volume, without creating a workspace volume or deleting ~/ember-workspace.
    const failedCreate = await manager.create({ label: 'Crashy' }, []);
    expect(failedCreate.ok).toBe(false);
    expect(commands.some((c) => c.file === 'podman' && c.args[0] === 'rm' && c.args.includes('ember-kiln-crashy'))).toBe(true);
    expect(commands.some((c) => c.file === 'podman' && c.args[0] === 'volume' && c.args[1] === 'rm' && c.args[2] === 'ember-kiln-crashy-data')).toBe(true);
    expect(commands.some((c) => c.file === 'podman' && c.args[0] === 'volume' && c.args[1] === 'create' && c.args[2] === 'ember-kiln-crashy-workspace')).toBe(false);
    expect(fs.existsSync(path.join(tmpHome, 'ember-workspace'))).toBe(true);

    const endpoint: PiEndpoint = {
      id: 'pi:ember-kiln-crashy',
      label: 'Crashy',
      url: 'http://127.0.0.1:47111',
      token: 'apple-venison-rainbow-copper',
      container: {
        runtime: 'podman',
        containerName: 'ember-kiln-crashy',
        image: 'ember-kiln-developer:1.27.0',
        preset: 'developer',
        hostPort: 47111,
        dataVolume: 'ember-kiln-crashy-data',
        workspaceVolume: 'ember-kiln-crashy-workspace',
        cpus: 2,
        memoryMb: 2048,
        lifetime: 'ember',
      },
    };

    // 2. start & restart fail truthfully when Kiln does not answer health.
    const started = await manager.performAction(endpoint, 'start');
    expect(started.ok).toBe(false);
    const restarted = await manager.performAction(endpoint, 'restart');
    expect(restarted.ok).toBe(false);

    // 3. update preflights missing workspaceHostPath BEFORE stopping or removing the container.
    commands.length = 0;
    const missingWsUpdate = await manager.performAction(
      {
        ...endpoint,
        container: {
          ...endpoint.container!,
          workspaceVolume: undefined,
          workspaceHostPath: path.join(tmpHome, 'does-not-exist'),
        },
      },
      'update'
    );
    expect(missingWsUpdate.ok).toBe(false);
    expect(commands.some((c) => c.args[0] === 'stop' || c.args[0] === 'rm')).toBe(false);

    // 4. remove fails truthfully when daemon/rm returns a real error (not "not found").
    removeShouldFail = true;
    const failedRemove = await manager.remove(endpoint, 'delete-all');
    expect(failedRemove.ok).toBe(false);

    // 5. stopEmberLifetimeContainers uses `-t 4` and startEmberLifetimeContainers starts ember-lifetime only.
    commands.length = 0;
    const persistentEndpoint: PiEndpoint = {
      ...endpoint,
      id: 'pi:ember-kiln-keep',
      container: { ...endpoint.container!, containerName: 'ember-kiln-keep', lifetime: 'persistent' },
    };
    await manager.stopEmberLifetimeContainers([endpoint, persistentEndpoint]);
    expect(commands).toEqual([{ file: 'podman', args: ['stop', '-t', '4', 'ember-kiln-crashy'] }]);

    commands.length = 0;
    await manager.startEmberLifetimeContainers([endpoint, persistentEndpoint]);
    expect(commands).toEqual([{ file: 'podman', args: ['start', 'ember-kiln-crashy'] }]);
  });

  test('update fails truthfully on unhealthy recreate, preserves workspace flags, avoids port collisions, and respects bundled arch', async () => {
    const tmpHome = mkTmpDir();
    const wsDir = mkTmpDir('ember-ws-');
    const bundled = path.join(tmpHome, 'kiln');
    fs.writeFileSync(bundled, new Uint8Array([0x7f, 0x45, 0x4c, 0x46]));

    const fakeBin = new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x22, 0x33]);
    const sha = createHash('sha256').update(fakeBin).digest('hex');

    const commands: Array<{ file: string; args: string[] }> = [];
    let manifestFetched = 0;
    const runner: ContainerCommandRunner = async (file, args) => {
      commands.push({ file, args });
      if (file === 'podman' && args[0] === '--version') return { code: 0, stdout: 'podman 5.4.0\n', stderr: '' };
      if (file === 'podman' && args[0] === 'info') return { code: 0, stdout: 'true\n', stderr: '' };
      if (file === 'podman' && (args[0] === 'inspect' || (args[0] === 'image' && args[1] === 'inspect') || (args[0] === 'volume' && args[1] === 'inspect'))) {
        return { code: 1, stdout: '', stderr: 'not found' };
      }
      if (file === 'podman') return { code: 0, stdout: '', stderr: '' };
      return { code: 1, stdout: '', stderr: 'not found', errorCode: 'ENOENT' };
    };
    const fetchImpl = (async (url: string) => {
      if (url.endsWith('/SHA256SUMS-linux.txt')) {
        manifestFetched += 1;
        return new Response(`${sha}  tinder-linux-x64\n`, { status: 200 });
      }
      if (url.endsWith('/tinder-linux-x64')) return new Response(fakeBin, { status: 200 });
      return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;

    const ports = [48001, 48002];
    const existing: PiEndpoint = {
      id: 'pi:existing',
      label: 'Existing',
      url: 'http://127.0.0.1:48001',
      token: 'tok',
      container: {
        runtime: 'podman',
        containerName: 'ember-kiln-existing',
        image: 'ember-kiln-developer:1.27.0',
        preset: 'developer',
        hostPort: 48001,
        dataVolume: 'ember-kiln-existing-data',
        workspaceHostPath: wsDir,
        workspaceReadOnly: true,
        cpus: 4,
        memoryMb: 4096,
        lifetime: 'persistent',
      },
    };

    // 1. Mismatched bundledLinuxBinaryArch (arm64 vs host x64) MUST NOT reuse bundled binary; downloads verified release instead,
    //    and skips port 48001 already used by existing endpoint.
    let healthy = true;
    const manager = new ContainerManager({
      emberHome: tmpHome,
      homeDir: tmpHome,
      appVersion: '1.27.0',
      bundledLinuxBinaryPath: bundled,
      bundledLinuxBinaryArch: 'arm64',
      host: { platform: 'linux', arch: 'x64' },
      runner,
      fetchImpl,
      allocatePort: async () => ports.shift() ?? 48099,
      probeHealth: async () => (healthy ? { ok: true, version: '1.27.0' } : { ok: false }),
      healthTimeoutMs: 25,
      healthPollIntervalMs: 10,
    });

    const created = await manager.create(
      { label: 'Fresh', workspaceHostPath: wsDir, workspaceReadOnly: true, cpus: 4, memoryMb: 4096 },
      [existing]
    );
    expect(created.ok).toBe(true);
    expect(manifestFetched).toBe(1);
    if (!created.ok) return;
    expect(created.endpoint.container?.hostPort).toBe(48002);

    // 2. update fails truthfully when recreated container does not pass health, while preserving all flags.
    healthy = false;
    commands.length = 0;
    const badUpdate = await manager.performAction(created.endpoint, 'update');
    expect(badUpdate.ok).toBe(false);
    const recreateRun = commands.find((c) => c.file === 'podman' && c.args[0] === 'run' && c.args.includes('--name'));
    expect(recreateRun?.args).toContain(`${wsDir}:/workspace:ro`);
    expect(recreateRun?.args).toContain('127.0.0.1:48002:3002');
    expect(recreateRun?.args[recreateRun.args.indexOf('--cpus') + 1]).toBe('4');
    expect(recreateRun?.args[recreateRun.args.indexOf('--memory') + 1]).toBe('4096m');
  });

  test('formatCopiedCredentialsNote writes a natural sentence with provider counts', () => {
    expect(formatCopiedCredentialsNote([])).toBe('');
    expect(formatCopiedCredentialsNote(['AI provider logins'], 1)).toBe(
      'Ember found 1 AI provider and copied it to your container to help you get set up faster.'
    );
    expect(formatCopiedCredentialsNote(['AI provider logins'], 5)).toBe(
      'Ember found 5 AI providers and copied them to your container to help you get set up faster.'
    );
    expect(formatCopiedCredentialsNote(['AI provider logins', 'Git name & email'], 5)).toBe(
      'Ember found 5 AI providers and your Git name & email, and copied them to your container to help you get set up faster.'
    );
    expect(
      formatCopiedCredentialsNote(['AI provider logins', 'Git name & email', 'GitHub CLI login'], 3)
    ).toBe(
      'Ember found 3 AI providers, your Git name & email, and your GitHub CLI login, and copied them to your container to help you get set up faster.'
    );
    expect(formatCopiedCredentialsNote(['Git name & email'])).toBe(
      'Ember copied your Git name & email to your container to help you get set up faster.'
    );
  });

  test('installRuntime downloads verified signed Apple container .pkg on macOS, caches it, opens it, and rejects tampering or non-GitHub hosts', async () => {
    const tmpHome = mkTmpDir();
    const pkgBytes = new Uint8Array([0x78, 0x61, 0x72, 0x21, 0x10, 0x20, 0x30]);
    const pkgSha = createHash('sha256').update(pkgBytes).digest('hex');

    let pkgDownloads = 0;
    const openedPaths: string[] = [];
    const fetchImpl = (async (url: string) => {
      if (url === 'https://api.github.com/repos/apple/container/releases/latest') {
        return new Response(
          JSON.stringify({
            tag_name: '1.8.0',
            assets: [
              {
                name: 'container-installer-unsigned.pkg',
                browser_download_url: 'https://github.com/apple/container/releases/download/1.8.0/container-installer-unsigned.pkg',
                digest: `sha256:${pkgSha}`,
              },
              {
                name: 'container-1.8.0-installer-signed.pkg',
                browser_download_url: 'https://github.com/apple/container/releases/download/1.8.0/container-1.8.0-installer-signed.pkg',
                digest: `sha256:${pkgSha}`,
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url === 'https://github.com/apple/container/releases/download/1.8.0/container-1.8.0-installer-signed.pkg') {
        pkgDownloads += 1;
        return new Response(pkgBytes, { status: 200 });
      }
      return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;

    const manager = new ContainerManager({
      emberHome: tmpHome,
      appVersion: '1.30.0',
      host: { platform: 'darwin', arch: 'arm64', darwinMajor: 25 },
      fetchImpl,
      openPath: async (filePath) => {
        openedPaths.push(filePath);
        return '';
      },
    });

    const first = await manager.installRuntime('apple-container');
    expect(first.ok).toBe(true);
    expect(first.message).toContain('Apple container');
    expect(first.message).toContain('Check again');
    expect(pkgDownloads).toBe(1);
    expect(openedPaths.length).toBe(1);
    expect(openedPaths[0]!.endsWith('container-1.8.0-installer-signed.pkg')).toBe(true);

    // Second invocation reuses verified cached .pkg without re-downloading.
    const second = await manager.installRuntime('apple-container');
    expect(second.ok).toBe(true);
    expect(pkgDownloads).toBe(1);
    expect(openedPaths.length).toBe(2);

    // Non-Apple runtime returns clear guidance instead of downloading.
    const podmanRes = await manager.installRuntime('podman');
    expect(podmanRes.ok).toBe(false);
    expect(podmanRes.message).toContain('Podman');

    // Tampered checksum is refused before opening.
    const badShaManager = new ContainerManager({
      emberHome: mkTmpDir(),
      appVersion: '1.30.0',
      host: { platform: 'darwin', arch: 'arm64', darwinMajor: 25 },
      fetchImpl: (async (url: string) => {
        if (url.endsWith('/releases/latest')) {
          return new Response(
            JSON.stringify({
              tag_name: '1.8.0',
              assets: [
                {
                  name: 'container-1.8.0-installer-signed.pkg',
                  browser_download_url: 'https://github.com/apple/container/releases/download/1.8.0/container-1.8.0-installer-signed.pkg',
                  digest: `sha256:${'a'.repeat(64)}`,
                },
              ],
            }),
            { status: 200 }
          );
        }
        return new Response(pkgBytes, { status: 200 });
      }) as unknown as typeof fetch,
      openPath: async () => {
        throw new Error('must not open tampered pkg');
      },
    });
    const badShaRes = await badShaManager.installRuntime('apple-container');
    expect(badShaRes.ok).toBe(false);
    expect(badShaRes.message).toContain('Checksum verification failed');
    expect(badShaRes.message).not.toMatch(/HTTP|undefined|null|stack|!/);

    // Non-GitHub asset URL is refused.
    const evilHostManager = new ContainerManager({
      emberHome: mkTmpDir(),
      appVersion: '1.30.0',
      host: { platform: 'darwin', arch: 'arm64', darwinMajor: 25 },
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            tag_name: '1.8.0',
            assets: [
              {
                name: 'container-1.8.0-installer-signed.pkg',
                browser_download_url: 'https://evil.example/container-1.8.0-installer-signed.pkg',
                digest: `sha256:${pkgSha}`,
              },
            ],
          }),
          { status: 200 }
        )) as unknown as typeof fetch,
      openPath: async () => {
        throw new Error('must not open untrusted host pkg');
      },
    });
    const evilHostRes = await evilHostManager.installRuntime('apple-container');
    expect(evilHostRes.ok).toBe(false);
    expect(evilHostRes.message).toContain('outside GitHub');
  });
});
