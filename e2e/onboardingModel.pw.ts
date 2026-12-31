import { expect, test } from '@playwright/test';

test('onboarding requires and saves an explicit default before opening the first agent', async ({ page }, testInfo) => {
  await page.goto('/?fixture=onboarding&noDock');
  const wizard = page.getByTestId('onboarding');
  await expect(wizard).toBeVisible();
  await expect(wizard.getByTestId('welcome-bots')).toBeVisible();
  const firstBot = wizard.getByRole('button', { name: 'Change color of bot 1' });
  await expect(firstBot).toHaveAttribute('data-color-index', '10');
  await firstBot.click();
  await expect(firstBot).toHaveAttribute('data-color-index', '11');
  await page.getByTestId('onboarding-next').click();
  await expect(wizard.getByRole('heading', { name: 'How do you want to set up Ember?' })).toBeVisible();
  const roles = wizard.getByRole('radio');
  await expect(roles).toHaveCount(3);
  await expect(roles.first()).toBeChecked();
  const explanation = wizard.getByTestId('setup-role-explanation');
  await expect(explanation).toContainText('Recommended for new users');
  await expect(explanation).toContainText('isolated sandbox');
  await roles.first().press('ArrowDown');
  await expect(roles.nth(1)).toBeChecked();
  await expect(explanation).toContainText('Direct access to your computer');
  await expect(explanation).toContainText('outside a sandbox');
  await page.getByTestId('onboarding-next').click();
  await expect(wizard.getByRole('heading', { name: 'Choose an AI provider' })).toBeVisible();
  await expect(wizard.getByText('Discovered providers', { exact: true })).toBeVisible();
  await expect(wizard.getByRole('button', { name: 'Add other providers' })).toBeVisible();
  await expect(page.getByTestId('onboarding-next')).toBeDisabled();
  await expect(wizard).toContainText('Please test a provider to continue.');
  await wizard.getByTestId('onboarding-discovered-providers').getByRole('button', { name: /^Test / }).first().click();
  await expect(wizard.getByTestId('onboarding-discovered-providers').getByText('Validated', { exact: true })).toBeVisible();
  await expect(page.getByTestId('onboarding-next')).toBeEnabled();
  await page.getByTestId('onboarding-next').click();
  const trigger = wizard.locator('#onboarding-default-model');
  await expect(trigger).toContainText('Choose a default model');
  await expect(wizard.getByRole('button', { name: 'Skip for now' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(wizard).toBeVisible();
  await expect(wizard.getByRole('button', { name: /Pick a workspace/ })).toBeDisabled();
  await expect(page.getByTestId('onboarding-next')).toBeDisabled();
  await page.screenshot({ path: testInfo.outputPath('onboarding-model.png'), fullPage: true });
  await trigger.click();
  const picker = page.getByRole('dialog', { name: 'Choose a model' });
  await expect(picker).toBeVisible();
  const rows = picker.locator('[data-model-key]');
  await expect.poll(() => rows.count()).toBeGreaterThan(1);
  const choice = await rows.nth(1).getAttribute('data-model-key');
  const choiceLabel = await rows.nth(1).locator('span').first().textContent();
  await rows.nth(1).click();
  await picker.getByRole('button', { name: 'Use as default', exact: true }).click();
  await expect.poll(() => page.evaluate(async () => {
    const settings = await window.ember.getSettings();
    return settings.instanceDefaults['pi:local']?.model;
  })).toEqual({ providerID: choice!.split('/')[0], modelID: choice!.slice(choice!.indexOf('/') + 1) });
  await expect(page.getByTestId('onboarding-next')).toBeEnabled();
  await expect(wizard.getByRole('button', { name: 'Change model' })).toBeVisible();
  await expect(wizard.getByRole('button', { name: /Yours to use/ })).toBeDisabled();
  await page.getByTestId('onboarding-next').click();
  await expect(wizard.getByRole('button', { name: 'Skip for now' })).toHaveCount(0);
  await expect(page.getByTestId('onboarding-next')).toHaveText(/Use workspace/);
  await wizard.getByText('Start in a different project', { exact: false }).click();
  await wizard.getByRole('button', { name: 'New bot project' }).click();
  const browse = page.getByRole('button', { name: 'Browse folders on this host', exact: true });
  if (await browse.isVisible()) await browse.click();
  await page.getByRole('button', { name: 'Open folder /workspace/channels', exact: true }).click();
  await page.getByRole('button', { name: 'Choose this folder', exact: true }).click();
  await page.getByTestId('onboarding-next').click();
  await expect.poll(() => page.evaluate(async () => (await window.ember.getSettings()).instanceDefaults['pi:local']?.workspaceDirectory)).toBe('/workspace');
  await expect(wizard.getByRole('heading', { name: 'Free, open source, and private.' })).toBeVisible();
  await wizard.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(wizard.getByRole('button', { name: 'New bot project' })).toHaveText('channels');
  await page.getByTestId('onboarding-next').click();
  await wizard.getByRole('button', { name: 'Finish', exact: true }).click();
  await expect(wizard).not.toBeVisible();
  await expect(page.getByRole('button', { name: 'New bot project' })).toHaveText('channels');
  await expect(page.getByRole('button', { name: 'Choose model', exact: true })).toContainText(choiceLabel!);
  await expect.poll(() => page.evaluate(async () => (await window.ember.getSettings()).instanceDefaults['pi:local']?.model)).toEqual({ providerID: choice!.split('/')[0], modelID: choice!.slice(choice!.indexOf('/') + 1) });
});

test('connect a provider first: top 5 popular + More, then Next to choose a default model', async ({ page }, testInfo) => {
  await page.goto('/?fixture=onboarding&noProviders&noDock');
  const wizard = page.getByTestId('onboarding');
  await expect(wizard.getByRole('list', { name: 'Setup steps' })).toHaveCount(0);
  await expect(wizard.getByTestId('welcome-bots')).toBeVisible();
  await page.getByTestId('onboarding-next').click();
  await expect(wizard.getByRole('list', { name: 'Setup steps' })).toHaveCount(0);
  await expect(wizard.getByRole('heading', { name: 'How do you want to set up Ember?' })).toBeVisible();
  await expect(wizard.getByRole('radio').first()).toBeChecked();
  await expect(wizard.getByTestId('setup-role-explanation')).toContainText('Recommended for new users');
  await wizard.getByRole('radio', { name: /Work directly on this computer/ }).check();
  await page.getByTestId('onboarding-next').click();
  await expect(wizard.getByRole('list', { name: 'Setup steps' })).toBeVisible();
  await expect(wizard.getByRole('heading', { name: 'Choose an AI provider' })).toBeVisible();
  await expect(wizard.locator('#onboarding-default-model')).toHaveCount(0);
  await expect(wizard.getByText('Providers on', { exact: true })).toHaveCount(0);
  await expect(wizard.locator('[data-provider-choice]')).toHaveCount(5);
  await expect(wizard.getByRole('button', { name: 'More', exact: true })).toBeVisible();
  await expect(page.getByTestId('onboarding-next')).toBeDisabled();
  await expect(wizard).toContainText('Please add a provider to continue.');
  await expect(wizard.getByRole('button', { name: 'Open OpenCode' })).toBeHidden();
  await wizard.getByText(/No token provider yet/).click();
  await expect(wizard.getByRole('button', { name: 'Open OpenCode', exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('onboarding-no-providers.png'), fullPage: true });
  await wizard.getByRole('searchbox').first().fill('faux');
  const key = wizard.getByLabel('API key for Faux Harness', { exact: true });
  await key.fill('mock-provider-key');
  await key.press('Enter');
  await expect(wizard.getByText('Discovered providers', { exact: true })).toBeVisible();
  await expect(wizard.getByRole('button', { name: 'Add other providers' })).toBeVisible();
  await expect(wizard.getByText(/No token provider yet/)).toHaveCount(0);
  await expect(page.getByTestId('onboarding-next')).toBeEnabled();
  await page.getByTestId('onboarding-next').click();
  await expect(wizard.locator('#onboarding-default-model')).toBeVisible();
  await expect(wizard.locator('#onboarding-default-model')).toContainText('Choose a default model');
  await expect(wizard.locator('#onboarding-default-model')).toBeFocused();
  await expect.poll(() => page.evaluate(async () => (await window.ember.getSettings()).instanceDefaults['pi:local']?.model)).toBeUndefined();
  await expect(wizard.locator('#onboarding-default-model')).toContainText('Choose a default model');
  await expect(wizard).toContainText('Choose an available model, then select Next');
  await expect(page.getByTestId('onboarding-next')).toBeDisabled();
  await page.screenshot({ path: testInfo.outputPath('onboarding-connected.png'), fullPage: true });
});

test('container setup is the recommended default and flows through naming computers, host provider copy, model and workspace', async ({ page }) => {
  await page.goto('/?fixture=onboarding&noDock&noProviders&hostProviders=openrouter:env,deepseek:opencode');
  const wizard = page.getByTestId('onboarding');
  const next = wizard.getByTestId('onboarding-next');
  await next.click();
  await expect(wizard.getByRole('heading', { name: 'How do you want to set up Ember?' })).toBeVisible();
  await expect(wizard.getByRole('radio', { name: /Work in a container on this computer/ })).toBeChecked();
  await expect(wizard).toContainText('Safe');
  await expect(wizard).toContainText('Some Risk');
  await expect(wizard.getByTestId('setup-role-explanation')).toContainText('Recommended for new users');
  await next.click();
  await expect(wizard.getByRole('heading', { name: 'Set up a container' })).toBeVisible();
  await expect(wizard).toContainText('Agents can do things like modify and update files.');
  await expect(next).toBeDisabled();
  await expect(wizard).toContainText('Create a container to continue.');
  await wizard.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(wizard.getByRole('heading', { name: /Sandbox is ready/ })).toBeVisible();
  await expect(wizard).toContainText(/YOLO mode is turned on by default inside your container sandbox/i);
  await expect.poll(() => page.evaluate(async () => {
    const settings = await window.ember.getSettings();
    const containerEp = settings.piEndpoints.find((ep) => Boolean(ep.container));
    return {
      lifetime: containerEp?.container?.lifetime,
      bypass: containerEp ? settings.instanceDefaults[containerEp.id]?.bypass : undefined,
    };
  })).toEqual({ lifetime: 'ember', bypass: true });
  await expect(next).toBeEnabled();
  await next.click();

  // Your computers step: explains both Container and Local and lets the user customize both names.
  await expect(wizard.getByRole('heading', { name: 'You now have two places to run bots' })).toBeVisible();
  await expect(wizard.getByLabel('Container name')).toHaveValue('Sandbox');
  await expect(wizard.getByLabel('Local computer name')).toHaveValue('This computer');
  await wizard.getByLabel('Container name').fill('Work Sandbox');
  await wizard.getByLabel('Local computer name').fill('My Mac');
  await next.click();
  await expect.poll(() => page.evaluate(async () => {
    const settings = await window.ember.getSettings();
    return {
      sandbox: settings.piEndpoints.find((ep) => Boolean(ep.container))?.label,
      local: settings.piEndpoints.find((ep) => ep.id === 'pi:local')?.label,
    };
  })).toEqual({ sandbox: 'Work Sandbox', local: 'My Mac' });

  // Providers step detects local host providers (env + OpenCode) and copies them into Work Sandbox.
  await expect(wizard.getByRole('heading', { name: 'Choose an AI provider' })).toBeVisible();
  const hostImport = wizard.getByTestId('host-providers-import');
  await expect(hostImport).toContainText('Found on this computer');
  await expect(hostImport).toContainText('OpenRouter');
  await expect(hostImport).toContainText('Environment Key');
  await expect(hostImport).toContainText('DeepSeek');
  await expect(hostImport).toContainText('OpenCode API key');
  await expect(next).toBeDisabled();
  await hostImport.getByRole('button', { name: 'Copy to Work Sandbox', exact: true }).click();
  await expect(wizard.getByTestId('onboarding-discovered-providers')).toContainText('Validated');
  await expect(next).toBeEnabled();
  await next.click();
  await wizard.locator('#onboarding-default-model').click();
  const picker = page.getByRole('dialog', { name: 'Choose a model' });
  await expect.poll(() => picker.locator('[data-model-key]').count()).toBeGreaterThan(0);
  await picker.locator('[data-model-key]').first().click();
  await picker.getByRole('button', { name: 'Use as default', exact: true }).click();
  await next.click();
  await expect(next).toHaveText(/Use workspace/);
});

test('a missing host offers a visible route back to connection recovery', async ({ page }) => {
  await page.goto('/?fixture=firstrun&noDock');
  const wizard = page.getByTestId('onboarding');
  await wizard.getByRole('button', { name: /Choose an AI provider/ }).click();
  await expect(wizard.locator('#onboarding-default-model')).toHaveCount(0);
  await expect(wizard).toContainText('Retry the included Kiln on this computer or connect another host');
  await wizard.getByRole('button', { name: 'Where to run Kiln', exact: true }).click();
  await expect(wizard.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
  await expect(wizard).toContainText('another computer');
});
