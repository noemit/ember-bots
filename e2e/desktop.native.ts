import { isolatedNativeEnvironment } from './fixtures/nativeEnvironment';
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { createRemoteServer } from '../electron/remoteServer';
import { hashRemotePassword, verifyRemotePassword } from '../electron/remoteAuth';
import type { ModelObservation } from '../electron/modelStats';
import type {} from '../src/types';

const loadPackage = createRequire(resolve('package.json'));
const listen = async (server: Server): Promise<string> => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No fixture port');
  return `http://127.0.0.1:${address.port}`;
};
const close = async (server: Server) => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
};

const resizeContent = async (app: ElectronApplication, width: number, height: number) => {
  await app.evaluate(({ BrowserWindow }, size) => {
    BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height);
  }, { width, height });
  const page = await app.firstWindow();
  // Keep renderer layout checks at the requested desktop viewport even if a headless compositor
  // retiles the native frame after setContentSize. Physical window-manager behavior is not this
  // isolated IPC/remote fixture's contract; verify the actual renderer viewport below.
  await page.setViewportSize({ width, height });
  await expect.poll(() => page.evaluate(() => ({ width: innerWidth, height: innerHeight })))
    .toEqual({ width, height });
};

test('built Electron and authenticated remote access preserve local work', async ({ browser }) => {
  const home = await mkdtemp(join(tmpdir(), 'ember-native-'));
  const chamber = join(home, 'openchamber');
  const ember = join(home, '.ember');
  const mutations: string[] = [];
  const now = Date.now();
  const upstream = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    if (request.method !== 'GET') mutations.push(`${request.method} ${path}`);
    let value: unknown = {};
    if (path === '/health') value = { ok: true };
    else if (path === '/api/session') value = { data: ['a', 'b'].map((id) => ({
      id, title: `Native session ${id}`, location: { directory: '/fixture/project' }, time: { updated: now },
    })), cursor: { next: null } };
    else if (/^\/api\/session\/(a|b)\/message$/.test(path)) {
      const id = path.split('/')[3];
      value = { data: [{ id: `answer-${id}`, type: 'assistant',
        time: { created: now - 3000, completed: now - 1000 },
        model: { providerID: 'fixture', id: 'model' }, tokens: { input: 100, output: 20 }, cost: 0.01,
        content: [{ type: 'text', text: `Native fixture response ${id}` }] }] };
    } else if (path === '/api/config/settings') value = { projects: [{ id: 'project', path: '/fixture/project', label: 'Fixture project' }] };
    else if (path === '/api/model') value = { data: [{ providerID: 'fixture', id: 'model', name: 'Fixture model' }] };
    else if (path === '/api/provider') value = { data: [{ id: 'fixture', name: 'Fixture' }] };
    else if (path === '/api/model/default') value = { data: { providerID: 'fixture', id: 'model' } };
    else if (path === '/api/permission/request' || path === '/api/form' || path === '/api/session/active' || path === '/api/sessions/status') value = { data: path.endsWith('/request') ? { items: [] } : {} };
    else if (path === '/api/message-queue') value = { revision: 1, sessions: [] };
    else if (path === '/api/permission-auto-accept') value = { sessions: {} };
    else if (path.endsWith('/scheduled-tasks')) value = { tasks: [] };
    else if (path.endsWith('/event') || path.endsWith('/stream')) response.statusCode = 404;
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(value));
  });
  let app: ElectronApplication | undefined;
  let remote: Server | undefined;
  const context = await browser.newContext();
  try {
    const upstreamUrl = await listen(upstream);
    await mkdir(chamber, { recursive: true });
    await mkdir(ember, { recursive: true });
    await mkdir(join(home, 'profile'), { recursive: true });
    await writeFile(join(chamber, 'settings.json'), JSON.stringify({ desktopHosts: [{ id: 'fixture', label: 'Isolated fixture', url: upstreamUrl }] }));
    const retained = {
      openSessions: ['fixture::a', 'fixture::b'], activeSession: 'fixture::a', splitView: true,
      sessionNotes: { 'fixture::a': [{ id: 'parked', text: 'Keep this note' }] },
    };
    const legacyGroups = [{ id: 'old', name: 'Old group', keys: ['fixture::b', 'fixture::a'], primaryKey: 'fixture::b' }];
    await writeFile(join(ember, 'settings.json'), JSON.stringify({
      ...retained, sessionGroups: legacyGroups, localHarnessEnabled: false, remoteAccessEnabled: false, piEndpoints: [],
    }));
    const bootstrap = join(home, 'bootstrap.cjs');
    await writeFile(bootstrap, `const { app } = require('electron');
app.on('browser-window-created', (_event, win) => win.setFocusable(false));
if (require('node:os').homedir() !== process.env.EMBER_TEST_HOME) throw new Error('Test home is not isolated');
app.setPath('userData', process.env.EMBER_TEST_PROFILE);
app.setPath('sessionData', process.env.EMBER_TEST_PROFILE);
require(process.env.EMBER_TEST_ENTRY);
`);
    const env: Record<string, string> = {
      ...isolatedNativeEnvironment(home),
      HOME: home, OPENCHAMBER_DATA_DIR: chamber, EMBER_TEST_HOME: home,
      EMBER_TEST_PROFILE: join(home, 'profile'), EMBER_TEST_ENTRY: resolve('dist-electron/main.js'),
    };
    app = await electron.launch({ executablePath: loadPackage('electron') as string, args: [bootstrap], env });
    const nativeWindow = await app.firstWindow();
    const errors: string[] = [];
    nativeWindow.on('pageerror', (error) => errors.push(error.message));
    await resizeContent(app, 1400, 900);
    await expect(nativeWindow.locator('textarea')).toHaveCount(2);
    await expect(nativeWindow.getByRole('log', { name: 'Conversation' }).getByText('Native fixture response a', { exact: true })).toBeVisible();
    await expect(nativeWindow.getByRole('log', { name: 'Conversation' }).getByText('Native fixture response b', { exact: true })).toBeVisible();
    expect(await nativeWindow.evaluate(() => Boolean(window.ember.capabilities))).toBe(true);

    await test.step('old manual groups disappear without changing the workspace or its notes', async () => {
      const loaded = await nativeWindow.evaluate(() => window.ember.getSettings());
      expect(loaded).not.toHaveProperty('sessionGroups');
      expect(loaded).toMatchObject(retained);
      // A stale renderer may still send the retired field with a supported preference.
      const patch = { theme: 'graphite', sessionGroups: legacyGroups };
      const saved = await nativeWindow.evaluate(patch => window.ember.setSettings(patch), patch);
      const disk = JSON.parse(await readFile(join(ember, 'settings.json'), 'utf8'));
      for (const settings of [saved, disk]) {
        expect(settings).not.toHaveProperty('sessionGroups');
        expect(settings).toMatchObject({ ...retained, theme: 'graphite' });
      }
    });

    await test.step('the native top bar keeps its sidebar control beside the name and clear of window buttons', async () => {
      const toolbar = nativeWindow.getByTestId('window-toolbar');
      const control = toolbar.getByRole('button', { name: 'Widen the session list', exact: true });
      const name = toolbar.locator('[data-app-name]');
      const toggleBox = (await control.boundingBox())!;
      const nameBox = (await name.boundingBox())!;
      if (process.platform === 'darwin') expect(toggleBox.x).toBeGreaterThanOrEqual(90);
      expect(toggleBox.x + toggleBox.width).toBeLessThan(nameBox.x);
      expect(await control.evaluate(node => getComputedStyle(node).getPropertyValue('-webkit-app-region'))).toBe('no-drag');
      await nativeWindow.screenshot({ path: '/tmp/ember-native-topbar.png' });
      await resizeContent(app!, 720, 600);
      // Native content size can settle before React's responsive controls receive the resize.
      // Wait for the actual toolbar layout as well; keep the same visible-boundary assertion.
      await expect.poll(async () => {
        const instances = (await toolbar.getByRole('button', { name: 'Computers', exact: true }).boundingBox())!;
        return instances.x + instances.width;
      }).toBeLessThanOrEqual(720);
      const mobileControl = (await toolbar.getByRole('button', { name: 'Toggle sessions sidebar', exact: true }).boundingBox())!;
      if (process.platform === 'darwin') expect(mobileControl.x).toBeGreaterThanOrEqual(90);
      await resizeContent(app!, 1400, 900);
    });

    await test.step('native IPC saves separate drafts and usage to the isolated home', async () => {
      await nativeWindow.locator('textarea').nth(0).fill('Native draft A');
      await nativeWindow.locator('textarea').nth(1).fill('Native draft B');
      await expect.poll(async () => {
        const stored = JSON.parse(await readFile(join(ember, 'settings.json'), 'utf8'));
        return Object.values(stored.composerDrafts ?? {}).map((draft) => (draft as { text: string }).text).sort();
      }).toEqual(['Native draft A', 'Native draft B']);
      // Usage observations are batched for one second; wait for persistence before reload.
      await expect.poll(async () => {
        try { return JSON.parse(await readFile(join(ember, 'model-stats.json'), 'utf8')).observations.length; }
        catch { return 0; }
      }).toBe(2);
      await nativeWindow.reload();
      await expect(nativeWindow.locator('textarea').nth(0)).toHaveValue('Native draft A');
      await expect(nativeWindow.locator('textarea').nth(1)).toHaveValue('Native draft B');
      const stored = JSON.parse(await readFile(join(ember, 'model-stats.json'), 'utf8'));
      expect(stored.observations).toHaveLength(2);
      expect(JSON.stringify(stored)).not.toContain('Native fixture response');
    });

    await test.step('avatar size persists through IPC and each column names its own destination', async () => {
      expect((await nativeWindow.evaluate(() => window.ember.getSettings())).blobSize).toBe('standard');
      await nativeWindow.evaluate(() => window.ember.setSettings({ blobSize: 'extra-large' }));
      expect(JSON.parse(await readFile(join(ember, 'settings.json'), 'utf8')).blobSize).toBe('extra-large');
      await nativeWindow.reload();
      for (const id of ['a', 'b']) {
        const column = nativeWindow.locator(`main[data-session-key="fixture::${id}"]`);
        await expect(column.locator('header')).toContainText(`Native session ${id}`);
        await expect(column.locator('textarea')).toHaveValue(`Native draft ${id.toUpperCase()}`);
        // These two bots share one project card, whose 48px avatars scale to 72px.
        await expect(nativeWindow.locator(`aside [data-session-key="fixture::${id}"] .blob`).first()).toHaveCSS('width', '72px');
      }
    });

    await test.step('conversation size is validated, saved through IPC, and restored after reload', async () => {
      const changed = await nativeWindow.evaluate(() => window.ember.setSettings({ conversationFontSize: 18 }));
      expect(changed.conversationFontSize).toBe(18);
      expect(JSON.parse(await readFile(join(ember, 'settings.json'), 'utf8')).conversationFontSize).toBe(18);
      const rejected = await nativeWindow.evaluate(() => window.ember.setSettings({ conversationFontSize: 99 }));
      expect(rejected.conversationFontSize).toBe(18);
      await nativeWindow.reload();
      await expect(nativeWindow.locator('.conversation-prose').first()).toHaveCSS('font-size', '18px');
      await expect(nativeWindow.locator('textarea').first()).toHaveCSS('font-size', '18px');
    });

    // Remote interactions no longer need a visible native window.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
    const password = randomBytes(24).toString('hex');
    const passwordHash = await hashRemotePassword(password);
    let settings = await nativeWindow.evaluate(() => window.ember.getSettings());
    const subscribers = new Set<(event: unknown) => void>();
    remote = createRemoteServer(resolve('dist'), {
      modelStats: {
        list: () => nativeWindow.evaluate(() => window.ember.getModelStats!()),
        observe: (values: unknown) => nativeWindow.evaluate((values) => window.ember.observeModels!(values as ModelObservation[]), values),
        clear: () => nativeWindow.evaluate(() => window.ember.clearModelStats!()),
      },
      listInstances: (refresh) => nativeWindow.evaluate((refresh) => window.ember.listInstances(refresh), refresh),
      getSettings: () => settings,
      setSettings: async (patch) => {
        settings = await nativeWindow.evaluate((patch) => window.ember.setSettings(patch as Parameters<typeof window.ember.setSettings>[0]), patch);
        return settings;
      },
      request: (instanceId, method, path, body) => nativeWindow.evaluate(({ instanceId, method, path, body }) => window.ember.request(instanceId, method, path as string, body), { instanceId, method, path, body }),
      verifyPassword: (candidate) => verifyRemotePassword(candidate, passwordHash),
      subscribeEvents: (listener) => { subscribers.add(listener); return () => { subscribers.delete(listener); }; },
      eventStatus: () => ({ fixture: false }),
    });
    const remoteUrl = await listen(remote);
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    await test.step('remote auth protects production assets and APIs', async () => {
      expect((await context.request.post(`${remoteUrl}/remote/settings`, { data: { theme: 'graphite' } })).status()).toBe(401);
      expect((await context.request.get(`${remoteUrl}/remote/model-stats`, { maxRedirects: 0 })).status()).toBe(302);
      await page.goto(remoteUrl);
      await expect(page.getByRole('heading', { name: 'Ember' })).toBeVisible();
      await page.getByLabel('Password').fill(password);
      await page.getByRole('button', { name: 'Sign in' }).click();
      await expect(page.locator('textarea')).toHaveCount(2);
      const cookie = (await context.cookies()).find((cookie) => cookie.name === 'ember_remote_session');
      expect(cookie?.httpOnly).toBe(true);
      expect(cookie?.sameSite).toBe('Strict');
      expect(await page.evaluate(() => window.ember.capabilities?.dockIcon)).toBe(false);
    });

    await test.step('remote drafts stay in the browser and never replace desktop drafts', async () => {
      await expect(page.locator('textarea').nth(0)).toHaveValue('');
      await expect(page.locator('textarea').nth(1)).toHaveValue('');
      await page.locator('textarea').nth(0).fill('Remote draft A');
      await expect(page.locator('textarea').nth(0)).toHaveValue('Remote draft A');
      // Remote private drafts live in App memory, not the settings bridge or desktop settings.
      expect(await page.evaluate(async () => (await window.ember.getSettings()).composerDrafts['fixture::a']?.text)).toBeUndefined();
      expect(await nativeWindow.evaluate(async () => (await window.ember.getSettings()).composerDrafts['fixture::a']?.text)).toBe('Native draft A');
      expect(await nativeWindow.evaluate(async () => (await window.ember.getSettings()).composerDrafts['fixture::b']?.text)).toBe('Native draft B');
      const stream = await page.evaluate(async () => {
        const abort = new AbortController();
        const response = await fetch('/remote/events', { signal: abort.signal });
        const first = await response.body!.getReader().read();
        abort.abort();
        return { type: response.headers.get('content-type'), encoding: response.headers.get('content-encoding'), text: new TextDecoder().decode(first.value) };
      });
      expect(stream.type).toContain('text/event-stream');
      expect(stream.encoding).toBeNull();
      expect(stream.text).toContain('ember:stream-status');
      // Deliberately discard this synthetic unsent browser draft; production warns before leaving.
      page.once('dialog', dialog => dialog.accept());
      await page.reload();
      await expect(page.locator('textarea')).toHaveCount(2);
      await expect(page.locator('textarea').nth(0)).toHaveValue('');
      await expect(page.locator('textarea').nth(1)).toHaveValue('');
      const storedDrafts = JSON.parse(await readFile(join(ember, 'settings.json'), 'utf8')).composerDrafts;
      expect(storedDrafts['fixture::a']?.text).toBe('Native draft A');
      expect(storedDrafts['fixture::b']?.text).toBe('Native draft B');
      await context.request.post(`${remoteUrl}/remote/logout`);
      expect((await context.request.post(`${remoteUrl}/remote/model-rating`, { data: { id: 'unknown', rating: 'helpful' } })).status()).toBe(401);
      expect((await context.request.get(`${remoteUrl}/remote/settings`, { maxRedirects: 0 })).status()).toBe(302);
    });
    expect(mutations).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
    if (remote) await close(remote);
    if (app) await app.close();
    await close(upstream);
    await rm(home, { recursive: true });
  }
});
