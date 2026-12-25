import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  isContainerActionKind,
  isContainerRuntimeKind,
  isRemoveContainerMode,
  parseContainerWorkspaceHostPath,
  parseCreateContainerRequest,
} from '../electron/transport';

describe('container IPC payload validation', () => {
  test('accepts only known runtimes, actions, and removal modes (no silent fallbacks)', () => {
    for (const runtime of ['apple-container', 'podman', 'wsl-podman', 'docker']) {
      expect(isContainerRuntimeKind(runtime)).toBe(true);
    }
    for (const bad of ['', 'lxc', 'PODMAN', null, undefined, 123, {}]) {
      expect(isContainerRuntimeKind(bad)).toBe(false);
    }

    for (const action of ['start', 'stop', 'restart', 'update']) {
      expect(isContainerActionKind(action)).toBe(true);
    }
    for (const bad of ['', 'kill', 'delete', null, undefined, 42]) {
      expect(isContainerActionKind(bad)).toBe(false);
    }

    for (const mode of ['disconnect-only', 'remove-container', 'delete-all']) {
      expect(isRemoveContainerMode(mode)).toBe(true);
    }
    for (const bad of ['', 'force', 'remove', null, undefined, true]) {
      expect(isRemoveContainerMode(bad)).toBe(false);
    }
  });

  test('validates CreateContainerRequest strictly and fails closed on passthrough', () => {
    expect(parseCreateContainerRequest(null).ok).toBe(false);
    expect(parseCreateContainerRequest([]).ok).toBe(false);
    expect(parseCreateContainerRequest({ label: '' }).ok).toBe(false);
    expect(parseCreateContainerRequest({ label: '   ' }).ok).toBe(false);
    expect(parseCreateContainerRequest({ label: 'a'.repeat(61) }).ok).toBe(false);
    expect(parseCreateContainerRequest({ label: 'bad\nname' }).ok).toBe(false);
    expect(parseCreateContainerRequest({ label: 'Sandbox', runtime: 'evil' }).ok).toBe(false);
    expect(parseCreateContainerRequest({ label: 'Sandbox', preset: 'root' }).ok).toBe(false);
    expect(parseCreateContainerRequest({ label: 'Sandbox', lifetime: 'forever' }).ok).toBe(false);
    expect(parseCreateContainerRequest({ label: 'Sandbox', cpus: 0 }).ok).toBe(false);
    expect(parseCreateContainerRequest({ label: 'Sandbox', cpus: 2.5 }).ok).toBe(false);
    expect(parseCreateContainerRequest({ label: 'Sandbox', memoryMb: 256 }).ok).toBe(false);
    expect(parseCreateContainerRequest({ label: 'Sandbox', workspaceHostPath: 123 }).ok).toBe(false);
    expect(parseCreateContainerRequest({ label: 'Sandbox', workspaceHostPath: '/tmp/a:/workspace:rw' }).ok).toBe(false);
    expect(parseCreateContainerRequest({ label: 'Sandbox', workspaceHostPath: 'relative/dir' }).ok).toBe(false);
    expect(parseCreateContainerRequest({ label: 'Sandbox', workspaceHostPath: '/tmp/a,ro' }).ok).toBe(false);
    expect(parseCreateContainerRequest({ label: 'Sandbox', workspaceHostPath: `/${'a'.repeat(500)}` }).ok).toBe(false);
    expect(parseCreateContainerRequest({ label: 'Sandbox', passthrough: [] }).ok).toBe(false);
    expect(parseCreateContainerRequest({ label: 'Sandbox', passthrough: { providers: 'yes' } }).ok).toBe(false);

    // Omitting passthrough fails closed so credentials are never copied implicitly.
    const minimal = parseCreateContainerRequest({ label: '  Sandbox  ' });
    expect(minimal).toEqual({
      ok: true,
      request: {
        label: 'Sandbox',
        passthrough: { providers: false, gitIdentity: false, ghToken: false },
      },
    });

    const full = parseCreateContainerRequest({
      label: 'Dev Box',
      runtime: 'podman',
      preset: 'developer',
      workspaceHostPath: '/home/dev/project',
      workspaceReadOnly: true,
      cpus: 4,
      memoryMb: 4096,
      lifetime: 'ember',
      passthrough: { providers: true, gitIdentity: true, ghToken: false },
    });
    expect(full).toEqual({
      ok: true,
      request: {
        label: 'Dev Box',
        runtime: 'podman',
        preset: 'developer',
        workspaceHostPath: '/home/dev/project',
        workspaceReadOnly: true,
        cpus: 4,
        memoryMb: 4096,
        lifetime: 'ember',
        passthrough: { providers: true, gitIdentity: true, ghToken: false },
      },
    });
  });

  test('accepts absolute POSIX and Windows drive host paths only', () => {
    expect(parseContainerWorkspaceHostPath('/home/user/repo')).toBe('/home/user/repo');
    expect(parseContainerWorkspaceHostPath('C:\\Users\\alice\\repo')).toBe('C:\\Users\\alice\\repo');
    expect(parseContainerWorkspaceHostPath('D:/work/app')).toBe('D:/work/app');
    expect(parseContainerWorkspaceHostPath('C:\\work:ro')).toBeUndefined();
    expect(parseContainerWorkspaceHostPath('/tmp/a:ro')).toBeUndefined();
    expect(parseContainerWorkspaceHostPath('-/tmp/a')).toBeUndefined();
    expect(parseContainerWorkspaceHostPath('work/app')).toBeUndefined();
  });
});

describe('container IPC desktop-only security boundary', () => {
  const main = readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf8');
  const preload = readFileSync(new URL('../electron/preload.ts', import.meta.url), 'utf8');
  const remoteServer = readFileSync(new URL('../electron/remoteServer.ts', import.meta.url), 'utf8');
  const remoteBridge = readFileSync(new URL('../src/remoteBridge.ts', import.meta.url), 'utf8');

  test('every container IPC handler enforces assertTrustedSender and strict validation', () => {
    for (const channel of [
      'ember:containers:probe',
      'ember:containers:start-runtime',
      'ember:containers:pick-folder',
      'ember:containers:create',
      'ember:containers:action',
      'ember:containers:remove',
    ]) {
      const idx = main.indexOf(`ipcMain.handle('${channel}'`);
      expect(idx).toBeGreaterThan(-1);
      const snippet = main.slice(idx, idx + 220);
      expect(snippet).toContain('assertTrustedSender(event);');
      expect(preload).toContain(`ipcRenderer.invoke('${channel}'`);
    }

    // Strict validators instead of silent fallbacks
    expect(main).toContain('if (!isContainerRuntimeKind(runtime))');
    expect(main).toContain('if (!isContainerActionKind(input.action))');
    expect(main).toContain('if (!isRemoveContainerMode(input.mode))');
    expect(main).toContain('parseCreateContainerRequest(raw)');

    // Container guard on action and remove, plus atomic settings mutations and secret masking
    expect(main).toContain('if (!endpoint || !endpoint.container)');
    expect(main).toContain('mutatePiEndpoints(');
    expect(main).toContain('maskSingleEndpoint(result.endpoint)');
    expect(main).toContain("containerManager.remove(result.endpoint, 'delete-all')");
  });

  test('lifecycle guards before-quit with primaryInstance and restores containers on boot/update failure', () => {
    const beforeQuitIdx = main.indexOf("app.on('before-quit'");
    expect(beforeQuitIdx).toBeGreaterThan(-1);
    const beforeQuit = main.slice(beforeQuitIdx);
    expect(beforeQuit).toContain('if (!primaryInstance) return;');
    expect(beforeQuit).toContain('stopEmberLifetimeContainers');
    expect(beforeQuit).toContain('restoreEmberContainersAfterUpdateFailure = updateRestartRequested;');
    expect(main).toContain('containerManager.startEmberLifetimeContainers(');
  });

  test('remote browser bridge and server never expose container management', () => {
    expect(preload).toContain('containerManagement: true');
    expect(remoteBridge).toContain('containerManagement: false');
    expect(remoteBridge).not.toContain('createContainerKiln');
    expect(remoteServer).not.toContain('/remote/containers');
  });
});

describe('mockPi container bridge parity', () => {
  test('allocates unique ports/names, preserves workspaceReadOnly, syncs settings/instances, and handles actions/remove', async () => {
    const previousWindow = (globalThis as { window?: unknown }).window;
    const storage = new Map<string, string>();
    if (!previousWindow) {
      (globalThis as { window?: unknown }).window = {
        location: { search: '' },
        setTimeout: globalThis.setTimeout,
        clearTimeout: globalThis.clearTimeout,
        localStorage: {
          getItem: (key: string) => storage.get(key) ?? null,
          setItem: (key: string, value: string) => {
            storage.set(key, value);
          },
          removeItem: (key: string) => {
            storage.delete(key);
          },
        },
      };
    }
    const events: unknown[] = [];
    let unsubscribe: (() => void) | undefined;
    try {
      const { bridge } = await import('../src/dev/mockPi');
      unsubscribe = bridge.onEvent?.((ev) => events.push(ev));

      const emptyLabel = await bridge.createContainerKiln!({ label: '   ' });
      expect(emptyLabel.ok).toBe(false);

      const first = await bridge.createContainerKiln!({
        label: 'Sandbox',
        runtime: 'podman',
        preset: 'developer',
        workspaceHostPath: '/workspace/app',
        workspaceReadOnly: true,
        lifetime: 'ember',
        passthrough: { providers: true, gitIdentity: false, ghToken: false },
      });
      expect(first.ok).toBe(true);
      if (!first.ok) throw new Error('expected ok');
      expect(first.endpoint.container?.workspaceHostPath).toBe('/workspace/app');
      expect(first.endpoint.container?.workspaceReadOnly).toBe(true);
      expect(first.seededCredentials).toEqual(['model provider credentials']);

      const second = await bridge.createContainerKiln!({
        label: 'Sandbox',
        passthrough: { providers: false, gitIdentity: false, ghToken: false },
      });
      expect(second.ok).toBe(true);
      if (!second.ok) throw new Error('expected ok');
      expect(second.endpoint.id).not.toBe(first.endpoint.id);
      expect(second.endpoint.url).not.toBe(first.endpoint.url);
      expect(second.endpoint.container?.hostPort).not.toBe(first.endpoint.container?.hostPort);
      expect(second.seededCredentials).toEqual([]);

      const settingsAfterCreate = await bridge.getSettings();
      expect(settingsAfterCreate.piEndpoints.some((e) => e.id === first.endpoint.id)).toBe(true);
      expect(settingsAfterCreate.piEndpoints.some((e) => e.id === second.endpoint.id)).toBe(true);

      const instancesAfterCreate = (await bridge.listInstances()) as Array<{ id: string; status: string }>;
      expect(instancesAfterCreate.find((i) => i.id === first.endpoint.id)?.status).toBe('ready');

      const stopped = await bridge.containerKilnAction!(first.endpoint.id, 'stop');
      expect(stopped.ok).toBe(true);
      const instancesAfterStop = (await bridge.listInstances()) as Array<{ id: string; status: string }>;
      expect(instancesAfterStop.find((i) => i.id === first.endpoint.id)?.status).toBe('unreachable');

      const updated = await bridge.containerKilnAction!(first.endpoint.id, 'update');
      expect(updated.ok).toBe(true);
      expect(updated.endpoint?.container?.kilnVersion).toBe('1.28.0');

      const removedFirst = await bridge.removeContainerKiln!(first.endpoint.id, 'delete-all');
      const removedSecond = await bridge.removeContainerKiln!(second.endpoint.id, 'remove-container');
      expect(removedFirst.ok).toBe(true);
      expect(removedSecond.ok).toBe(true);

      const settingsAfterRemove = await bridge.getSettings();
      expect(settingsAfterRemove.piEndpoints.some((e) => e.id === first.endpoint.id)).toBe(false);
      expect(settingsAfterRemove.piEndpoints.some((e) => e.id === second.endpoint.id)).toBe(false);
      expect(events.some((ev) => (ev as { type?: string })?.type === 'ember:instances-updated')).toBe(true);
    } finally {
      unsubscribe?.();
      if (!previousWindow) {
        delete (globalThis as { window?: unknown }).window;
      }
    }
  });
});

