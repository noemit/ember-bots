import { expect, test } from '@playwright/test';

test('connect to a host from a small screen without copying its provider setup', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 640 });
  await page.goto('/?fixture=onboarding&noProviders&noDock');
  const wizard = page.getByTestId('onboarding');
  const next = wizard.getByTestId('onboarding-next');
  await next.click();
  await wizard.getByRole('radio', { name: /Work directly on this computer/ }).check();
  await wizard.getByRole('radio', { name: /Work directly on this computer/ }).press('ArrowDown');
  await expect(wizard.getByRole('radio', { name: /Connect to Ember on another computer/ })).toBeChecked();
  await expect(wizard.getByRole('button', { name: /Choose an AI provider|Choose a default model|Pick a workspace/ })).toHaveCount(0);
  await next.click();
  await expect(wizard).toContainText(/other computer.*Settings.*Share this Kiln/s);
  await expect(next).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(wizard).toBeVisible();
  await wizard.getByLabel('Computer or container name').fill('Tower');
  await wizard.getByLabel('Kiln URL', { exact: true }).fill('https://tower.example');
  await page.screenshot({ path: testInfo.outputPath('remote-connection.png') });
  await page.evaluate(() => {
    const accepted = window.ember.testPiEndpoint!;
    window.ember.testPiEndpoint = async draft => {
      window.ember.testPiEndpoint = accepted;
      return { outcome: 'unreachable', host: draft.label, message: '' };
    };
  });
  await wizard.getByLabel('Bearer token', { exact: true }).fill('synthetic-only');
  const connect = wizard.getByRole('button', { name: 'Connect', exact: true });
  await connect.click();
  await expect(wizard.getByRole('status')).toContainText(/Tower.*Check.*again/);
  await expect(next).toBeDisabled();
  expect(await page.evaluate(async () => (await window.ember.getSettings()).piEndpoints.map(endpoint => endpoint.id))).toEqual(['pi:local']);
  await connect.click();
  await expect(wizard.getByRole('heading', { name: 'Connected to Tower' })).toBeVisible();
  await wizard.getByRole('button', { name: 'Change connection' }).click();
  await wizard.getByRole('button', { name: 'Use Tower' }).click();
  await next.click();
  await expect(wizard).toContainText(/conversations are stored on the computer running Kiln/);
  await expect(next).toBeInViewport();
  await next.click();
  await expect(page.locator('main[data-session-key^="pi:tower::"]')).toBeVisible();
  expect(await page.evaluate(async () => (await window.ember.getSettings()).instanceDefaults)).toEqual({});
});

test('a remote-only client can finish with an empty host; model choice belongs to the new draft', async ({ page }) => {
  await page.route(/\/src\/dev\/mockPi\.ts(?:\?|$)/, async route => {
    const response = await route.fetch();
    const script = `
      settings.piEndpoints = [{id:'pi:studio', label:'Studio', url:'https://studio.example', token:'fixture-only'}];
      const originalRequest = bridge.piRequest;
      bridge.piRequest = async (id, path, ...rest) => {
        if (path === '/conversations') return { ok: true, status: 200, data: { conversations: [] } };
        const result = await originalRequest(id, path, ...rest);
        if (path === '/models') delete result.data.default;
        return result;
      };
    `;
    await route.fulfill({ response, body: (await response.text()) + script });
  });
  await page.goto('/?fixture=onboarding&noDock');
  const wizard = page.getByTestId('onboarding');
  const next = wizard.getByTestId('onboarding-next');
  await next.click();
  await wizard.getByRole('radio', { name: /Connect to Ember on another computer/ }).check();
  await next.click();
  await wizard.getByRole('button', { name: 'Use Studio' }).click();
  await next.click();
  await next.click();
  await expect(wizard).toHaveCount(0);
  await expect(page.getByText('New bot on Studio', { exact: true })).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: /Studio.*default model/ })).toBeVisible();
  await page.getByRole('button', { name: 'Choose model', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Choose a model' })).toBeVisible();
});
