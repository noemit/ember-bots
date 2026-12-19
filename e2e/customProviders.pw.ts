import { expect, test, type Page } from '@playwright/test';
import type {} from '../src/types';

async function editor(page: Page, url = 'http://spark:8000/v1') {
  await page.getByRole('button', { name: 'Add custom provider' }).click();
  const form = page.getByRole('form', { name: 'Custom provider editor' });
  await form.getByLabel('Display name').fill('Spark DeepSeek');
  await form.getByLabel('Base URL', { exact: true }).fill(url);
  return form;
}

test('model settings follow the destination, not each keystroke in the base URL', async ({ page }) => {
  await page.goto('/?noDock');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('tab', { name: 'Providers', exact: true }).click();
  const form = await editor(page);
  const url = form.getByLabel('Base URL', { exact: true });
  const model = form.getByLabel('Model to configure');
  const context = form.getByLabel('Context window', { exact: true });
  const images = form.getByLabel('Image input', { exact: true });
  const saveAndEdit = async () => {
    await form.getByRole('button', { name: 'Save custom provider' }).click();
    await page.getByRole('button', { name: 'Keep current default' }).click();
    await page.getByRole('button', { name: 'Edit Spark DeepSeek' }).click();
  };
  await form.getByLabel('Model IDs').fill('one\ntwo');
  await context.fill('65536');
  await images.selectOption('images');
  await model.selectOption('two');
  await context.fill('131072');
  await images.selectOption('text');
  await saveAndEdit();

  await url.clear();
  await url.fill('http://SPARK:8000/v1/');
  await saveAndEdit();
  await expect(context).toHaveValue('65536');
  await expect(images).toHaveValue('images');
  await model.selectOption('two');
  await expect(context).toHaveValue('131072');
  await expect(images).toHaveValue('text');

  await url.fill('http://spark:8000/other/v1');
  await expect(context).toHaveValue('');
  await expect(images).toHaveValue('auto');
  await context.fill('32768');
  await saveAndEdit();
  await expect(context).toHaveValue('');
  await expect(images).toHaveValue('auto');
  await model.selectOption('two');
  await expect(context).toHaveValue('32768');
  await expect(images).toHaveValue('auto');
});

test('an older Kiln still saves model IDs without offering settings it would ignore', async ({ page }) => {
  await page.goto('/?noDock');
  await page.waitForFunction(() => Boolean(window.ember?.piRequest));
  await page.evaluate(() => {
    const request = window.ember.piRequest!;
    window.ember.piRequest = async <T,>(id: string, path: string, init?: { method?: string; body?: unknown }) => {
      if (path === '/custom-providers' && init?.method === 'POST') {
        sessionStorage.setItem('custom-fields', JSON.stringify(Object.keys(init.body as object)));
      }
      const response = await request<T>(id, path, init);
      if (path === '/custom-providers' && (!init?.method || init.method === 'GET')) {
        delete (response.data as { supportsModelSettings?: boolean }).supportsModelSettings;
      }
      return response;
    };
  });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('tab', { name: 'Providers', exact: true }).click();
  const form = await editor(page);
  await form.getByLabel('Model IDs').fill('local-model');
  await expect(form).toContainText(/ember-harness.*update Kiln/i);
  await expect(form.getByLabel('Context window')).toHaveCount(0);
  await expect(form.getByLabel('Image input')).toHaveCount(0);
  await form.getByRole('button', { name: 'Save custom provider' }).click();
  await expect(page.getByRole('region', { name: 'Default model for new chats' })).toContainText('Spark DeepSeek');
  const fields = await page.evaluate(() => JSON.parse(sessionStorage.getItem('custom-fields')!));
  expect(fields).toContain('modelIds');
  expect(fields).not.toContain('modelLimits');
  expect(fields).not.toContain('modelVision');
});

test('custom provider discovery, explicit default choice, edit and remove in Settings', async ({ page }) => {
  await page.goto('/?noDock');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('tab', { name: 'Providers', exact: true }).click();
  const form = await editor(page);
  await form.getByLabel('API key (optional)').fill('mock-only-secret');
  await form.getByRole('button', { name: 'Discover models', exact: true }).click();
  await expect(form.getByLabel('Model IDs')).toHaveValue('deepseek-v4.1-flash');
  await expect(form.getByLabel('Context window', { exact: true })).toHaveValue('1048576');
  const imageInput = form.getByLabel('Image input', { exact: true });
  await expect(imageInput.locator('option:checked')).toHaveText('Automatic (images detected)');
  await imageInput.selectOption('text');
  await form.getByLabel('Context window', { exact: true }).fill('65536');
  await form.getByLabel('Maximum output tokens', { exact: true }).fill('8192');
  await form.getByRole('button', { name: 'Discover models', exact: true }).click();
  await expect(form.getByLabel('Context window', { exact: true })).toHaveValue('65536');
  await expect(imageInput).toHaveValue('text');
  await form.getByLabel('Model IDs').fill('deepseek-v4.1-flash\nqwen-local');
  const modelToConfigure = form.getByLabel('Model to configure');
  const outputLimit = form.getByLabel('Maximum output tokens', { exact: true });
  await expect(modelToConfigure).toHaveValue('deepseek-v4.1-flash');
  await modelToConfigure.selectOption('qwen-local');
  await expect(imageInput.locator('option:checked')).toHaveText('Automatic (text only)');
  await imageInput.selectOption('images');
  await expect(outputLimit).toHaveValue('');
  await outputLimit.fill('0');
  await modelToConfigure.selectOption('deepseek-v4.1-flash');
  await expect(outputLimit).toHaveValue('8192');
  await form.getByRole('button', { name: 'Save custom provider' }).click();
  await expect(modelToConfigure).toHaveValue('qwen-local');
  await expect(page.getByRole('status').filter({ hasText: 'positive whole token counts' })).toBeVisible();
  await outputLimit.fill('2048');
  await page.screenshot({ path: '/tmp/ember-custom-provider-limits.png' });
  await form.getByRole('button', { name: 'Save custom provider' }).click();
  const confirmation = page.getByRole('region', { name: 'Default model for new chats' });
  await expect(confirmation).toContainText('Spark DeepSeek');
  await confirmation.getByRole('button', { name: 'Keep current default' }).click();
  await expect.poll(() => page.evaluate(async () => JSON.stringify(await window.ember.getSettings()))).not.toContain('mock-only-secret');
  await page.getByRole('button', { name: 'Edit Spark DeepSeek' }).click();
  await expect(form.getByLabel('API key (optional)')).toHaveCount(0);
  await expect(form.getByLabel('Context window', { exact: true })).toHaveValue('65536');
  await expect(outputLimit).toHaveValue('8192');
  await expect(imageInput).toHaveValue('text');
  await imageInput.selectOption('auto');
  await expect(imageInput.locator('option:checked')).toHaveText('Automatic (images detected)');
  await modelToConfigure.selectOption('qwen-local');
  await expect(outputLimit).toHaveValue('2048');
  await expect(imageInput).toHaveValue('images');
  await form.getByLabel('Display name').fill('Spark renamed');
  await form.getByLabel('Replace or remove saved API key').check();
  await expect(form.getByLabel('API key (optional)')).toHaveValue('');
  await form.getByLabel('Model IDs').fill('deepseek-manual');
  await expect(modelToConfigure).toHaveValue('deepseek-manual');
  await expect(outputLimit).toHaveValue('');
  await form.getByRole('button', { name: 'Save custom provider' }).click();
  await confirmation.getByRole('button', { name: 'Keep current default' }).click();
  await expect(page.getByText('http://spark:8000/v1 · No key needed')).toBeVisible();
  await page.screenshot({ path: '/tmp/ember-custom-providers-settings.png' });
  await page.keyboard.press('Escape');
  await page.locator('aside').getByRole('button', { name: 'New bot', exact: true }).first().click();
  await page.getByRole('button', { name: 'Choose model' }).click();
  const picker = page.getByRole('dialog', { name: 'Choose a model' });
  await picker.getByLabel('Search models').fill('deepseek-manual');
  await expect(picker.getByRole('button', { name: /deepseek-manual/ }).first()).toBeVisible();
  await picker.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('tab', { name: 'Providers', exact: true }).click();
  await page.getByRole('button', { name: 'Remove Spark renamed', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Remove Spark renamed' })).toContainText('Existing model choices stay unchanged');
  await page.getByRole('button', { name: 'Confirm remove' }).click();
  await expect(page.getByRole('button', { name: 'Edit Spark renamed' })).toHaveCount(0);
});

test('onboarding supports a keyless manual model when discovery fails, without silently choosing a default', async ({ page }) => {
  await page.goto('/?fixture=onboarding&noProviders&noDock');
  const wizard = page.getByTestId('onboarding');
  await wizard.getByRole('button', { name: /Choose an AI/ }).click();
  const form = await editor(page, 'http://spark:8000/broken');
  await form.getByRole('button', { name: 'Discover models', exact: true }).click();
  await expect(wizard.getByRole('status')).toContainText('enter model IDs manually');
  await form.getByLabel('Model IDs').fill('deepseek-v4.1-flash');
  await form.getByRole('button', { name: 'Save custom provider' }).click();
  await expect(wizard.getByRole('region', { name: 'Default model for new chats' })).toHaveCount(0);
  const choice = wizard.getByLabel('Default model for');
  await expect(choice).toBeVisible(); await expect(choice).toHaveValue('');
  await expect(page.getByTestId('onboarding-next')).toBeDisabled();
  const option = choice.locator('option').filter({ hasText: 'deepseek-v4.1-flash' });
  await choice.selectOption((await option.getAttribute('value'))!);
  await expect(page.getByTestId('onboarding-next')).toBeEnabled();
  await expect.poll(() => page.evaluate(async () => (await window.ember.getSettings()).instanceDefaults['pi:local']?.model?.modelID)).toBe('deepseek-v4.1-flash');
  await page.screenshot({ path: '/tmp/ember-custom-providers-onboarding.png' });
});
