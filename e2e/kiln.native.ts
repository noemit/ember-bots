import { isolatedNativeEnvironment } from './fixtures/nativeEnvironment';
import { initializeFirstRunSettings } from '../electron/settingsFile';
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import type {} from '../src/types';

const load = createRequire(resolve('package.json'));
const binary = resolve('build/harness', process.platform === 'win32' ? 'kiln.exe' : 'kiln');
const tinder = resolve('release', ['tinder', process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux', process.arch].join('-') + (process.platform === 'win32' ? '.exe' : ''));
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const freePort = (): Promise<number> => new Promise((resolve, reject) => {
  const server = createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const port = (server.address() as { port: number }).port;
    server.close((error) => error ? reject(error) : resolve(port));
  });
});

const launch = async (home: string, override = binary): Promise<ElectronApplication> => {
  const profile = join(home, 'profile');
  await mkdir(profile, { recursive: true });
  // Seed a genuinely fresh profile through production initialization. A bare settings file
  // without the first-run marker describes an older installation, whose healthy Kiln correctly
  // skips onboarding. Existing profiles still retain their original setup/dismissal state.
  initializeFirstRunSettings(join(profile, 'settings.json'), join(profile, 'hearth.sqlite'));
  const env = { ...isolatedNativeEnvironment(home), HOME: home, EMBER_DATA_DIR: profile,
    EMBER_BUNDLED_HARNESS: override, OPENCHAMBER_DATA_DIR: join(home, 'openchamber'),
    HEARTH_AUTORELOAD: '0' };
  // Separate Chromium profiles let two isolated Ember instances run simultaneously.
  const bootstrap = join(home, 'bootstrap.cjs');
  await writeFile(bootstrap, `const { app } = require('electron');
app.on('browser-window-created', (_event, win) => win.setFocusable(false));
app.setPath('userData', ${JSON.stringify(join(home, 'chromium'))});
app.setPath('sessionData', ${JSON.stringify(join(home, 'chromium'))});
require(${JSON.stringify(resolve('dist-electron/main.js'))});
`);
  const app = await electron.launch({ executablePath: load('electron') as string, args: [bootstrap], env });
  const window = await app.firstWindow();
  // Electron pages do not inherit Playwright's configured browser viewport. Keep this desktop
  // layout check independent of a headless window manager tiling two native test windows.
  await window.setViewportSize({ width: 1280, height: 1000 });
  return app;
};

const local = async (app: ElectronApplication) => {
  const window = await app.firstWindow();
  await expect.poll(() => window.evaluate(async () => (await window.ember.getSettings()).localHarnessState?.kind))
    .toBe('started');
  return window.evaluate(async () => (await window.ember.getSettings()).piEndpoints.find((item) => item.id === 'pi:local')!);
};

test('Retry starts a missing bundled Kiln; isolated profiles have different ports and quit stops each child', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ember-kiln-native-'));
  const home = join(root, 'first');
  const otherHome = join(root, 'second');
  const missing = join(root, 'kiln');
  let app: ElectronApplication | undefined;
  let other: ElectronApplication | undefined;
  let pid: number | undefined;
  let otherPid: number | undefined;
  try {
    // A fresh canary must not discover credentials from the daily profile.
    await mkdir(join(home, '.ember'), { recursive: true });
    await writeFile(join(home, '.ember', 'hearth.token'), 'daily-profile-token');
    app = await launch(home, missing);
    const window = await app.firstWindow();
    await expect(window.getByTestId('onboarding')).toBeVisible();
    await window.getByRole('button', { name: /Check this computer/ }).click();
    await expect(window.getByText(/Local engine is not ready/)).toBeVisible();
    expect(await window.evaluate(async () => (await window.ember.getSettings()).piEndpoints)).toEqual([]);
    await symlink(binary, missing);
    await window.getByRole('button', { name: 'Retry', exact: true }).click();
    const endpoint = await local(app);
    pid = JSON.parse(await readFile(join(home, 'profile', 'ember-harness.lock'), 'utf8')).pid;
    const response = await fetch(`${endpoint.url}/health`, { headers: { authorization: `Bearer ${endpoint.token}` } });
    expect(response.status).toBe(200);
    expect((await response.json()).version).toBe(load('./packages/kiln/package.json').version);

    other = await launch(otherHome);
    const otherEndpoint = await local(other);
    const otherWindow = await other.firstWindow();
    await expect(otherWindow.getByTestId('onboarding')).toBeVisible();
    expect(await otherWindow.evaluate(async () => Boolean((await window.ember.getSettings()).onboardedAt))).toBe(false);
    await otherWindow.reload();
    await expect(otherWindow.getByTestId('onboarding')).toBeVisible();
    const localSetup = otherWindow.getByRole('radio', { name: /Set Ember up on this computer/ });
    await expect(localSetup).toBeChecked();
    await expect(otherWindow.getByRole('radio')).toHaveCount(2);
    await otherWindow.screenshot({ path: test.info().outputPath('onboarding-introduction.png') });
    const introduction = await otherWindow.getByTestId('onboarding').innerText();
    expect(introduction).not.toMatch(/\b(instance|harness|GUI|credential|NAS)\b/i);
    expect(introduction).toMatch(/model and workspace.*run bots here/i);
    const surface = await otherWindow.getByTestId('onboarding-surface').evaluate(node => {
      const bounds = node.getBoundingClientRect();
      return { width: bounds.width, height: bounds.height, viewportWidth: innerWidth, viewportHeight: innerHeight,
        radius: getComputedStyle(node).borderRadius };
    });
    expect(surface.width).toBe(surface.viewportWidth);
    expect(surface.height).toBe(surface.viewportHeight);
    expect(surface.radius).toBe('0px');
    await localSetup.press('ArrowDown');
    await expect(otherWindow.getByRole('radio', { name: /Connect to Ember on another computer/ })).toBeChecked();
    await otherWindow.getByTestId('onboarding-next').click();
    await expect(otherWindow.getByLabel('Computer or container name')).toBeVisible();
    await expect(otherWindow.getByTestId('onboarding-next')).toBeDisabled();
    await otherWindow.getByRole('button', { name: 'Back', exact: true }).click();
    await localSetup.check();
    await otherWindow.getByTestId('onboarding-next').click();
    await expect(otherWindow.getByRole('searchbox').first()).toBeVisible();
    await expect(otherWindow.getByRole('button', { name: /Pick a workspace/ })).toBeDisabled();
    // This offline profile has no provider/default model: setup must not claim to be finished.
    await expect(otherWindow.getByTestId('onboarding-next')).toBeDisabled();
    await expect(otherWindow.getByRole('button', { name: 'Continue', exact: true })).toBeDisabled();
    // Independently exercise the post-setup draft/lifecycle contract, without adding a real key
    // or pretending that the providerless onboarding flow was completed through the UI.
    await otherWindow.evaluate(() => window.ember.setSettings({ onboardingDismissedAt: Date.now() }));
    await otherWindow.reload();
    await expect(otherWindow.getByTestId('onboarding')).toHaveCount(0);
    await expect(otherWindow.getByRole('textbox', { name: 'Message your bot', exact: true })).toBeVisible();
    await expect(otherWindow.getByLabel('New bot instance')).toHaveCount(0);
    await expect(otherWindow.getByTestId('home-view')).toHaveCount(0);
    await otherWindow.getByRole('textbox', { name: 'Message your bot', exact: true }).fill('Unsent first session draft');
    await expect.poll(() => otherWindow.evaluate(async () => (await window.ember.getSettings()).composerDrafts['new::pi:local']?.text)).toBe('Unsent first session draft');
    await otherWindow.reload();
    await expect(otherWindow.getByRole('textbox', { name: 'Message your bot', exact: true })).toHaveValue('Unsent first session draft');
    await expect(otherWindow.getByTestId('home-view')).toHaveCount(0);
    const conversations = await fetch(`${otherEndpoint.url}/conversations`, { headers: { authorization: `Bearer ${otherEndpoint.token}` } });
    expect((await conversations.json()).conversations).toHaveLength(0);
    otherPid = JSON.parse(await readFile(join(otherHome, 'profile', 'ember-harness.lock'), 'utf8')).pid;
    expect(otherEndpoint.url).not.toBe(endpoint.url);
    expect(otherEndpoint.token).not.toBe(endpoint.token);
    await app.close(); app = undefined;
    await expect.poll(() => alive(pid!)).toBe(false);
    expect(alive(otherPid!)).toBe(true);
    await other.close(); other = undefined;
    await expect.poll(() => alive(otherPid!)).toBe(false);
  } finally {
    if (app) await app.close();
    if (other) await other.close();
    for (const child of [pid, otherPid]) if (child && alive(child)) process.kill(child, 'SIGKILL');
    await rm(root, { recursive: true, force: true });
  }
});

test('a second desktop opens an existing Kiln chat without configuring a local model and restores it on relaunch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ember-client-native-'));
  const clientHome = join(root, 'client');
  let host: ElectronApplication | undefined;
  let client: ElectronApplication | undefined;
  try {
    host = await launch(join(root, 'host'));
    const endpoint = await local(host);
    const response = await fetch(`${endpoint.url}/conversations`, {
      method: 'POST',
      headers: { authorization: `Bearer ${endpoint.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Print studio checklist', cwd: root }),
    });
    expect(response.status).toBe(201);
    const { id } = await response.json();
    client = await launch(clientHome);
    await local(client);
    const page = await client.firstWindow();
    const wizard = page.getByTestId('onboarding');
    await wizard.getByRole('radio', { name: /Connect to Ember on another/ }).check();
    const next = wizard.getByTestId('onboarding-next');
    await next.click();
    await wizard.getByLabel('Computer or container name').fill('Studio');
    await wizard.getByLabel('Kiln URL', { exact: true }).fill(endpoint.url);
    await wizard.getByLabel('Bearer token', { exact: true }).fill(endpoint.token);
    await wizard.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(wizard.getByRole('heading', { name: 'Connected to Studio' })).toBeVisible();
    await next.click();
    if (await wizard.getByRole('radio', { name: 'Check automatically' }).isVisible()) await next.click();
    await wizard.getByRole('button', { name: 'Finish', exact: true }).click();
    const key = `pi:studio::${id}`;
    await expect(page.locator(`main[data-session-key="${key}"]`)).toBeVisible();
    await expect.poll(() => page.evaluate(async () => (await window.ember.getSettings()).activeSession)).toBe(key);
    expect(await page.evaluate(async () => (await window.ember.getSettings()).instanceDefaults['pi:local']?.model)).toBeUndefined();
    await client.close();
    client = await launch(clientHome);
    const restored = await client.firstWindow();
    await expect(restored.locator(`main[data-session-key="${key}"]`)).toBeVisible();
    await expect(restored.getByTestId('onboarding')).toHaveCount(0);
  } finally {
    await client?.close();
    await host?.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('standalone Tinder serves without Bun on PATH and survives quitting a connected Ember', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ember-tinder-native-'));
  const backendHome = join(root, 'backend');
  const home = join(root, 'desktop');
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  let child: ChildProcess | undefined;
  let app: ElectronApplication | undefined;
  try {
    const printed = spawnSync(tinder, ['token', '--json', '--home', backendHome, '--port', String(port)], {
      cwd: root, encoding: 'utf8', env: { ...isolatedNativeEnvironment(root), HOME: root, PATH: '' },
    });
    expect(printed.status).toBe(0);
    expect(JSON.parse(printed.stdout).localUrl).toBe(url);
    const service = spawnSync(tinder, ['service-config', '--platform', 'darwin', '--home', backendHome, '--port', String(port)], {
      cwd: root, encoding: 'utf8', env: { ...isolatedNativeEnvironment(root), HOME: root, PATH: '' },
    });
    expect(service.status).toBe(0);
    expect(service.stdout.trimStart()).toMatch(/^<\?xml/);
    expect(service.stdout).toContain(tinder);
    expect(service.stdout).not.toContain('$bunfs');
    if (process.platform === 'darwin') {
      expect(spawnSync('/usr/bin/plutil', ['-lint', '-'], { input: service.stdout }).status).toBe(0);
    }
    child = spawn(tinder, ['serve', '--home', backendHome, '--port', String(port), '--workspace', root], {
      cwd: root, stdio: 'ignore', env: { ...isolatedNativeEnvironment(root), HOME: root, PATH: '', HEARTH_BIND: '127.0.0.1', HEARTH_AUTORELOAD: '0' },
    });
    let token = '';
    await expect.poll(async () => {
      try {
        token = (await readFile(join(backendHome, 'hearth.token'), 'utf8')).trim();
        return (await fetch(`${url}/health`, { headers: { authorization: `Bearer ${token}` } })).status;
      } catch { return 0; }
    }).toBe(200);
    await mkdir(join(home, 'profile'), { recursive: true });
    await writeFile(join(home, 'profile', 'settings.json'), JSON.stringify({
      piEndpoints: [{ id: 'pi:tinder', label: 'Standalone', url, token }],
    }));
    app = await launch(home);
    const window = await app.firstWindow();
    await expect.poll(() => window.evaluate(async () => {
      const instances = await window.ember.listInstances(true) as { id: string; status: string }[];
      return instances.find((item) => item.id === 'pi:tinder')?.status;
    })).toBe('ready');
    await app.close(); app = undefined;
    expect(child.exitCode).toBeNull();
    expect((await fetch(`${url}/health`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
  } finally {
    if (app) await app.close();
    if (child && child.exitCode === null) {
      const exited = new Promise((resolve) => child!.once('exit', resolve));
      child.kill('SIGTERM');
      await exited;
    }
    await rm(root, { recursive: true, force: true });
  }
});
