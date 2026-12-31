import type {} from '../src/types';
import { _electron as electron, expect, test } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { mkdtemp, mkdir, readFile, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { isolatedNativeEnvironment } from './fixtures/nativeEnvironment';

const startOfflineModelServer = async (): Promise<{ port: number; close: () => Promise<void> }> => {
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      if (req.url?.endsWith('/models')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', data: [{ id: 'packaging-fixture', object: 'model' }] }));
        return;
      }
      let stream = true;
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { stream?: boolean };
        if (typeof body.stream === 'boolean') stream = body.stream;
      } catch {
        // default to SSE stream
      }
      if (stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        res.write(
          `data: ${JSON.stringify({
            id: 'cmpl-fixture',
            object: 'chat.completion.chunk',
            created: 1,
            model: 'packaging-fixture',
            choices: [{ index: 0, delta: { role: 'assistant', content: 'ok' }, finish_reason: null }],
          })}\n\n`
        );
        res.write(
          `data: ${JSON.stringify({
            id: 'cmpl-fixture',
            object: 'chat.completion.chunk',
            created: 1,
            model: 'packaging-fixture',
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          })}\n\n`
        );
        res.end('data: [DONE]\n\n');
      } else {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'cmpl-fixture',
            object: 'chat.completion',
            created: 1,
            model: 'packaging-fixture',
            choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
          })
        );
      }
    });
  });
  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', () => resolveListen()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    port,
    close: () => new Promise<void>((resolveClose) => server.close(() => resolveClose())),
  };
};

// Runs the app produced by electron-builder, including its own bundled Kiln.
// Never substitutes a checkout binary: a wrong resource filename must fail this check.
//
// Exercise local setup using a keyless catalogue entry. No discovery or model call is needed.
// Compare paths through `join`, not string literals with "/", on Windows.
test('the packaged app starts its bundled Kiln in a fresh profile', async () => {
  const executable = process.env.EMBER_PACKAGED_EXECUTABLE;
  test.skip(!executable, 'Set EMBER_PACKAGED_EXECUTABLE to the built app.');
  const profile = await mkdtemp(join(tmpdir(), 'ember-packaged-'));
  const workspaceRoot = join(profile, 'workspace');
  await mkdir(join(workspaceRoot, 'Existing project'), { recursive: true });
  const workspace = await realpath(workspaceRoot);
  const mockModelServer = await startOfflineModelServer();
  const env = { ...isolatedNativeEnvironment(profile), EMBER_DATA_DIR: profile, OPENCHAMBER_DATA_DIR: join(profile, 'openchamber') };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.EMBER_BUNDLED_HARNESS;
  const app = await electron.launch({ executablePath: resolve(executable!), env });
  let pid: number | undefined;
  try {
    const applicationPath = await app.evaluate(({ app }) => app.getAppPath());
    if (applicationPath.endsWith('.asar')) {
      // Vite ships the renderer and its notices. Only main-process dependencies need raw modules.
      const { listPackage } = await import('@electron/asar');
      const entries = new Set(listPackage(applicationPath).map(name => name.replaceAll('\\', '/')));
      expect(entries.has('/dist/renderer-licenses.md')).toBe(true);
      for (const name of ['electron-updater', 'undici', 'yaml']) {
        expect(entries.has(`/node_modules/${name}/package.json`), name).toBe(true);
      }
      for (const name of ['react-dom', 'lucide-react', 'framer-motion']) {
        expect(entries.has(`/node_modules/${name}/package.json`), name).toBe(false);
      }
    }
    if (process.env.EMBER_EXPECT_MANUAL_PACKAGE === '1') {
      // Electron's evaluation context has no dynamic-import callback. Read metadata in the
      // test process, using the ASAR reader for an actual package (plain fs for source rehearsals).
      const metadata = JSON.parse(applicationPath.endsWith('.asar')
        ? (await import('@electron/asar')).extractFile(applicationPath, 'package.json').toString()
        : await readFile(join(applicationPath, 'package.json'), 'utf8'));
      expect(metadata.emberUpdateChannel).toBeUndefined();
    }
    const window = await app.firstWindow();
    await window.setViewportSize({ width: 1600, height: 1000 });
    await expect(window.getByTestId('onboarding')).toBeVisible();
    await expect(window.getByRole('heading', { name: 'Welcome to Ember' })).toBeVisible();
    await expect.poll(() => window.evaluate(async () => (await window.ember.getSettings()).localHarnessState?.kind), { timeout: 30000 }).toBe('started');
    pid = JSON.parse(await readFile(join(profile, 'ember-harness.lock'), 'utf8')).pid;
    const endpoint = await window.evaluate(async () => (await window.ember.getSettings()).piEndpoints.find(e => e.id === 'pi:local')!);
    const response = await fetch(`${endpoint.url}/health`, { headers: { authorization: `Bearer ${endpoint.token}` } });
    expect(response.ok).toBe(true);
    const wizard = window.getByTestId('onboarding');
    const next = wizard.getByTestId('onboarding-next');
    await next.click();
    await expect(wizard.getByRole('radio', { name: /Work in a container on this computer\./ })).toBeChecked();
    const localRadio = wizard.getByRole('radio', { name: /Work directly on this computer\./ });
    await expect(localRadio).toBeVisible();
    await expect(wizard.getByRole('radio', { name: /Connect to Ember on another computer\./ })).toBeVisible();
    await localRadio.check();
    await next.click();
    const modelStep = wizard.getByRole('button', { name: /Choose a default model/ });
    const folders = wizard.getByRole('button', { name: /Pick a workspace/ });
    await expect(folders).toBeDisabled();
    await expect(next).toBeDisabled();
    if (process.env.EMBER_VERIFY_OPENAI_LOGIN === '1') {
      await window.getByRole('button', { name: 'OpenAI (ChatGPT Plus/Pro)', exact: true }).click();
      await expect(window.getByRole('button', { name: /Copy code/ })).toBeVisible({ timeout: 30000 });
      await expect(window.getByRole('heading', { name: 'Sign in to OpenAI (ChatGPT Plus/Pro)', exact: true })).toBeVisible();
      const link = window.getByRole('link', { name: 'Open auth.openai.com' });
      await expect(link).toHaveAttribute('href', 'https://auth.openai.com/codex/device');
      await window.screenshot({ path: test.info().outputPath('packaged-openai-signin.png') });
      await window.getByRole('button', { name: 'Cancel', exact: true }).click();
      const cancelled = await window.evaluate(() => window.ember.piRequest!<{ status: string }>('pi:local', '/providers/openai-codex/login'));
      expect(cancelled.data.status).toBe('failed');
    }

    const moreProviders = wizard.getByRole('button', { name: /^(More|Add other providers)$/ });
    if (await moreProviders.isVisible()) await moreProviders.click();
    await wizard.getByRole('button', { name: 'Add custom provider' }).click();
    const editor = wizard.getByRole('form', { name: 'Custom provider editor' });
    await editor.getByLabel('Display name').fill('Offline fixture');
    await editor.getByLabel('Base URL', { exact: true }).fill(`http://127.0.0.1:${mockModelServer.port}/v1`);
    await editor.getByLabel('Model IDs').fill('packaging-fixture');
    await editor.getByRole('button', { name: 'Save custom provider' }).click();
    await expect(next).toBeEnabled({ timeout: 15000 });
    await next.click();
    const model = wizard.getByLabel('Default model for');
    await expect(model).toContainText('Choose a default model');
    await expect(folders).toBeDisabled();
    await model.click();
    const modelDialog = window.getByRole('dialog', { name: 'Choose a model' });
    await modelDialog.getByLabel('Search models').fill('packaging-fixture');
    await modelDialog.locator('[data-model-key]').filter({ hasText: 'packaging-fixture' }).first().click();
    await modelDialog.getByRole('button', { name: 'Use as default', exact: true }).click();
    await next.click();
    await expect(window.getByRole('heading', { name: 'Where does your work live?' })).toBeVisible();
    await expect(wizard.getByRole('button', { name: /Yours to use/ })).toBeDisabled();

    await window.getByRole('button', { name: 'Choose workspace', exact: true }).click();
    const picker = window.getByRole('dialog', { name: 'Choose your workspace', exact: true });
    await expect(picker).toBeVisible();
    await picker.getByRole('button', { name: 'Enter a path…', exact: true }).click();
    await picker.getByRole('textbox', { name: 'Existing folder path' }).fill(workspace);
    await picker.getByRole('button', { name: 'Open path', exact: true }).click();

    // The subfolder that already exists is offered as a destination.
    const existing = picker.getByRole('button', { name: `Open folder ${join(workspace, 'Existing project')}`, exact: true });
    await expect(existing).toBeVisible();

    // Cancelling a new folder leaves the disk untouched.
    await picker.getByRole('button', { name: /^New folder…$/ }).click();
    await picker.getByRole('textbox', { name: 'New folder name' }).fill('Cancelled');
    await picker.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(await stat(join(workspace, 'Cancelled')).catch(() => null)).toBeNull();

    // A known duplicate is rejected before submission, with a recovery rather than an overwrite.
    await picker.getByRole('button', { name: /^New folder…$/ }).click();
    await picker.getByRole('textbox', { name: 'New folder name' }).fill('Existing project');
    await expect(picker.getByRole('button', { name: 'Create folder', exact: true })).toBeDisabled();
    const refusal = picker.getByRole('alert');
    await expect(refusal).toBeVisible();
    await expect(refusal).toContainText(/already exists/i);
    await expect(refusal).toContainText(/cancel.*open|another name/i);
    expect((await stat(join(workspace, 'Existing project'))).isDirectory()).toBe(true);

    // A new name works, navigates into it, and is persisted as the workspace.
    await picker.getByRole('textbox', { name: 'New folder name' }).fill('New workspace');
    await picker.getByRole('button', { name: 'Create folder', exact: true }).click();
    await expect(picker.getByText(/No subfolders here/)).toBeVisible();
    await picker.getByRole('button', { name: 'Choose this workspace', exact: true }).click();
    await expect(picker).toHaveCount(0);
    const created = join(workspace, 'New workspace');
    expect((await stat(created)).isDirectory()).toBe(true);
    await expect(wizard.getByText(created, { exact: true })).toBeVisible();
    await expect(next).toContainText(basename(created));
    await window.screenshot({ path: test.info().outputPath('packaged-setup.png') });
    await next.click();
    await expect.poll(() => window.evaluate(async () => (await window.ember.getSettings()).instanceDefaults['pi:local']))
      .toMatchObject({ workspaceDirectory: created, model: { modelID: 'packaging-fixture' } });
    await expect(wizard.getByRole('button', { name: /Yours to use/ })).toBeEnabled();

    // ---- The choice survives a relaunch ------------------------------------------------------
    await window.evaluate(() => window.ember.setSettings({ theme: 'graphite' }));
    await window.reload();
    await next.click();
    await wizard.getByRole('radio', { name: /Work directly on this computer\./ }).check();
    await next.click();
    await wizard.getByRole('button', { name: 'Test Offline fixture' }).click();
    await expect(next).toBeEnabled({ timeout: 15000 });
    await modelStep.click();
    await expect(wizard.getByRole('button', { name: 'Change model' })).toBeVisible();
    await folders.click();
    await expect(window.getByRole('button', { name: 'Choose workspace', exact: true })).toContainText(basename(created));
    await expect(window.getByTestId('onboarding').getByText(created, { exact: true })).toBeVisible();
    expect(isAbsolute(created)).toBe(true);
    await expect(next).toBeEnabled();
    await window.screenshot({ path: test.info().outputPath('packaged-setup-dark.png') });
    await wizard.getByRole('button', { name: /Yours to use/ }).click();
    await wizard.getByRole('button', { name: 'Finish', exact: true }).click();
    await expect(wizard).toHaveCount(0);
    await expect(window.getByRole('button', { name: 'New bot project' })).toContainText(basename(created));
  } finally {
    await app.close();
    await mockModelServer.close();
    if (pid) await expect.poll(() => { try { process.kill(pid!, 0); return true; } catch { return false; } }).toBe(false);
    await rm(profile, { recursive: true, force: true });
  }
});
