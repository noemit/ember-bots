import { expect, test, type Page } from '@playwright/test';

const chooseModel = async (page: Page, composerKey = 'local::perf-0') => {
  await page.getByRole('button', { name: 'Choose model' }).first().click();
  const picker = page.getByRole('dialog', { name: 'Choose a model' });
  await picker.getByRole('searchbox', { name: 'Search models' }).fill('GPT-5');
  await picker.getByRole('button', { name: 'GPT-5', exact: true }).click();
  await picker.getByRole('combobox', { name: 'Reasoning level' }).click();
  await page.getByRole('option', { name: 'high', exact: true }).click();
  await picker.getByRole('button', { name: 'Done', exact: true }).click();
  await expect.poll(() => page.evaluate(async (key) => (await window.ember.getSettings()).composerDrafts[key]?.modelId, composerKey)).toBe('openai/gpt-5');
};

const captureSends = async (page: Page) => page.evaluate(() => {
  const original = window.ember.request;
  window.ember.request = async (instanceId, method, path, body) => {
    // An explicit model choice lands on /model (sticky session setting) before /prompt;
    // queued sends stay on the OpenChamber message-queue route.
    if (method === 'POST' && (path.endsWith('/model') || path.endsWith('/prompt') || /\/message-queue\/sessions\/[^/]+\/items/.test(path))) {
      const captured = JSON.parse(sessionStorage.getItem('model-test-requests') ?? '[]');
      sessionStorage.setItem('model-test-requests', JSON.stringify([...captured, { path, body }]));
    }
    return original(instanceId, method, path, body);
  };
});

const capturedSends = (page: Page) => page.evaluate(() => JSON.parse(sessionStorage.getItem('model-test-requests') ?? '[]'));
const capturedModelCalls = async (page: Page) =>
  (await capturedSends(page)).filter((entry: { path: string }) => entry.path.endsWith('/model'));

test.beforeEach(async ({ page }) => {
  await page.goto('/?fixture=performance&noDock&legacy');
  await expect(page.locator('textarea')).toHaveCount(2);
  await chooseModel(page);
});

test('explicit model and effort survive sending, clearing, and a reload with stale session metadata', async ({ page }) => {
  await captureSends(page);
  await page.locator('textarea').first().fill('Send with my chosen model');
  await page.locator('textarea').first().press('Enter');
  await expect.poll(() => capturedModelCalls(page)).toMatchObject([{ body: { model: { providerID: 'openai', id: 'gpt-5', variant: 'high' } } }]);
  await page.waitForTimeout(1000);
  await expect.poll(() => page.evaluate(async () => (await window.ember.getSettings()).composerDrafts['local::perf-0'])).toMatchObject({ text: '', modelId: 'openai/gpt-5', variant: 'high' });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Choose model' }).first()).toContainText('GPT-5');
  await captureSends(page);
  await page.locator('textarea').first().fill('Another message');
  await page.locator('textarea').first().fill('');
  await page.locator('textarea').first().fill('Still the chosen model');
  await page.locator('textarea').first().press('Enter');
  await expect.poll(() => capturedModelCalls(page)).toMatchObject([
    { body: { model: { providerID: 'openai', id: 'gpt-5', variant: 'high' } } },
    { body: { model: { providerID: 'openai', id: 'gpt-5', variant: 'high' } } },
  ]);
});

for (const busy of [false, true]) {
  test(`unavailable explicit models never ${busy ? 'queue' : 'send'} using a fallback`, async ({ page }) => {
    await page.goto(`/?fixture=performance&noDock&missingModel=openai/gpt-5${busy ? '&busy' : ''}&legacy`);
    await expect(page.locator('textarea')).toHaveCount(2);
    await expect(page.getByRole('button', { name: 'Choose model' }).first()).not.toContainText('Server default');
    await captureSends(page);
    await page.locator('textarea').first().fill('Keep this draft until I choose a model');
    await page.locator('textarea').first().press('Enter');
    await page.waitForTimeout(800);
    expect(await capturedSends(page)).toEqual([]);
    await expect(page.locator('textarea').first()).toHaveValue('Keep this draft until I choose a model');
    await expect(page.getByRole('alert').filter({ hasText: 'openai/gpt-5' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Choose model' }).first()).toContainText('openai/gpt-5');
    await page.locator('textarea').first().press('Alt+Enter');
    await page.locator('textarea').first().press('ControlOrMeta+Enter');
    await page.locator('main').first().getByRole('button', { name: /Send note: Keep this draft/ }).click();
    await page.waitForTimeout(300);
    expect(await capturedSends(page)).toEqual([]);
    if (busy) {
      await expect(page.locator('main').first().getByRole('button', { name: /Send note: Keep this draft/ })).toBeVisible();
    } else {
      // An idle send retains a failed bubble rather than the note; neither path may lose the text.
      const retained = page.locator('main').first().getByRole('article').filter({ hasText: 'Keep this draft until I choose a model' });
      await expect(retained).toContainText('Not sent');
      await expect(retained.getByRole('button', { name: 'Send again', exact: true })).toBeVisible();
    }
    await page.getByRole('button', { name: 'Choose model' }).first().click();
    const picker = page.getByRole('dialog', { name: 'Choose a model' });
    await expect(picker.getByRole('button', { name: 'Done', exact: true })).toBeDisabled();
    await expect(picker.getByRole('status')).toContainText('openai/gpt-5');
  });
}

test('catalogue refresh cannot replace a missing choice and restores it when available again', async ({ page }) => {
  await page.evaluate(() => {
    const original = window.ember.request;
    sessionStorage.setItem('model-test-hide', 'yes');
    window.ember.request = async (instance, method, path, body) => {
      const response = await original(instance, method, path, body);
      if (path === '/api/model' && sessionStorage.getItem('model-test-hide') === 'yes') {
        const data = response.data as { data: Array<{ providerID: string }> };
        return { ...response, data: { data: data.data.filter((entry) => entry.providerID !== 'openai') } };
      }
      return response;
    };
  });
  await page.getByRole('button', { name: 'Choose model' }).first().click();
  const picker = page.getByRole('dialog', { name: 'Choose a model' });
  await expect(picker.getByRole('status')).toContainText('openai/gpt-5');
  await picker.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'openai/gpt-5' })).toBeVisible();
  await page.evaluate(() => sessionStorage.setItem('model-test-hide', 'no'));
  await page.getByRole('button', { name: 'Refresh models', exact: true }).first().click();
  await expect(page.getByRole('button', { name: 'Choose model' }).first()).toContainText('GPT-5');
  await expect(page.getByRole('alert').filter({ hasText: 'openai/gpt-5' })).toHaveCount(0);
  await captureSends(page);
  await page.locator('textarea').first().fill('The same choice returned');
  await page.locator('textarea').first().press('Enter');
  await expect.poll(() => capturedModelCalls(page)).toMatchObject([{ body: { model: { providerID: 'openai', id: 'gpt-5', variant: 'high' } } }]);
});

test('an unavailable reasoning level requires an explicit replacement', async ({ page }) => {
  await page.evaluate(() => {
    const original = window.ember.request;
    window.ember.request = async (instance, method, path, body) => {
      const response = await original(instance, method, path, body);
      if (path === '/api/model') {
        const data = response.data as { data: Array<{ providerID: string; id: string; variants: Array<{ id: string }> }> };
        const entry = data.data.find((model) => model.providerID === 'openai' && model.id === 'gpt-5');
        if (entry) entry.variants = [{ id: 'low' }];
      }
      return response;
    };
  });
  await page.getByRole('button', { name: 'Choose model' }).first().click();
  const picker = page.getByRole('dialog', { name: 'Choose a model' });
  await expect(picker.getByRole('status')).toContainText('reasoning level high');
  await expect(picker.getByRole('button', { name: 'Done', exact: true })).toBeDisabled();
  await picker.getByRole('combobox', { name: 'Reasoning level' }).click();
  await page.getByRole('option', { name: 'low', exact: true }).click();
  await picker.getByRole('button', { name: 'Done', exact: true }).click();
  await captureSends(page);
  await page.locator('textarea').first().fill('Use the effort I explicitly selected');
  await page.locator('textarea').first().press('Enter');
  await expect.poll(() => capturedModelCalls(page)).toMatchObject([{ body: { model: { providerID: 'openai', id: 'gpt-5', variant: 'low' } } }]);
});

test('closing and reopening a column preserves its model choice', async ({ page }) => {
  const column = page.locator('main[data-session-key="local::perf-0"]');
  await column.getByRole('button', { name: 'Close this column', exact: true }).click();
  await expect(column).toHaveCount(0);
  await page.locator('aside').getByRole('button', { name: 'Performance session 0', exact: true }).click();
  await expect(column.getByRole('button', { name: 'Choose model' })).toContainText('GPT-5');
  await captureSends(page);
  const input = column.getByRole('textbox', { name: 'Message your bot' });
  await input.fill('Still my model after restoring');
  await input.press('Enter');
  await expect.poll(() => capturedModelCalls(page)).toMatchObject([{ body: { model: { providerID: 'openai', id: 'gpt-5', variant: 'high' } } }]);
});

test('queueing preserves the selected model and reasoning in sendConfig', async ({ page }) => {
  await page.goto('/?fixture=performance&noDock&busy&legacy');
  await expect(page.getByRole('textbox', { name: 'Queue a follow-up message' }).first()).toBeVisible();
  await captureSends(page);
  await page.locator('textarea').first().fill('Queue this with GPT-5');
  await page.locator('textarea').first().press('Enter');
  await expect.poll(() => capturedSends(page)).toMatchObject([{ body: { item: { sendConfig: { providerID: 'openai', modelID: 'gpt-5', variant: 'high' } } } }]);
  await page.waitForTimeout(1000);
  await expect.poll(() => page.evaluate(async () => (await window.ember.getSettings()).composerDrafts['local::perf-0']?.modelId)).toBe('openai/gpt-5');
});

test('server default is used only after explicitly choosing it', async ({ page }) => {
  await page.getByRole('button', { name: 'Choose model' }).first().click();
  const picker = page.getByRole('dialog', { name: 'Choose a model' });
  await picker.getByRole('button', { name: 'Anthropic / Claude Sonnet (Server default)', exact: true }).click();
  await picker.getByRole('button', { name: 'Done', exact: true }).click();
  await captureSends(page);
  await page.locator('textarea').first().fill('Use the server default intentionally');
  await page.locator('textarea').first().press('Enter');
  await expect.poll(async () => (await capturedSends(page)).length).toBe(1);
  expect((await capturedSends(page))[0].body).not.toHaveProperty('model');
  await page.waitForTimeout(1000);
  await expect.poll(() => page.evaluate(async () => (await window.ember.getSettings()).composerDrafts['local::perf-0']?.modelId)).toBe('default');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Choose model' }).first()).toContainText('Server default');
});

/**
 * A failed send keeps the message and the model choice.
 *
 * This used to assert that the text reappeared in the composer. That stopped being the design twice
 * over: the failed-delivery bubble arrived in 0.12.0 — the message keeps its own row with Send
 * again / Copy / Discard — and `retainOnFailure` in 0.29.0 made the composer deliberately hand the
 * text to that bubble instead of restoring it. The text still cannot be lost; it just lives in the
 * bubble now, which is the better home because the retry carries the model choice with it.
 */
test('failed sends keep the message and the retained model choice', async ({ page }) => {
  await page.evaluate(() => {
    const original = window.ember.request;
    window.ember.request = async (instance, method, path, body) => path.endsWith('/prompt')
      ? { ok: false, status: 503, data: { error: 'Synthetic provider failure' } }
      : original(instance, method, path, body);
  });
  await page.locator('textarea').first().fill('Keep this failed message');
  await page.locator('textarea').first().press('Enter');

  // The reason is named, not swallowed into a generic failure.
  await expect(page.getByRole('alert').filter({ hasText: 'Synthetic provider failure' })).toBeVisible();

  // The message keeps its own bubble rather than vanishing, and a delivery row beside it names the
  // failure and offers the ways out.
  await expect(page.getByRole('log', { name: 'Conversation' }).getByText('Keep this failed message')).toBeVisible();
  const failed = page.getByRole('status').filter({ hasText: 'Not sent' });
  await expect(failed).toBeVisible();
  await expect(failed.getByRole('button', { name: 'Send again' })).toBeVisible();
  await expect(failed.getByRole('button', { name: 'Discard' })).toBeVisible();

  // And the model choice made before the attempt is still the one on the composer.
  await expect(page.getByRole('button', { name: 'Choose model' }).first()).toContainText('GPT-5');
});

test('new-agent creation transfers the chosen model to the created session', async ({ page }) => {
  await page.getByRole('button', { name: 'New session in Habit', exact: true }).first().click();
  await expect(page.locator('textarea')).toHaveCount(1);
  // Rail ordering can place the other host's Habit project first; target the host under test explicitly.
  await page.getByRole('combobox', { name: 'New bot instance' }).click();
  await page.getByRole('option', { name: 'MacBook', exact: true }).click();
  await chooseModel(page, 'new::local');
  await captureSends(page);
  await page.locator('textarea').fill('Create using this model');
  await page.locator('textarea').press('Enter');
  await expect.poll(() => capturedModelCalls(page)).toMatchObject([{ body: { model: { providerID: 'openai', id: 'gpt-5', variant: 'high' } } }]);
  const id = decodeURIComponent((await capturedModelCalls(page))[0].path.split('/')[3]);
  await expect.poll(() => page.evaluate(async (id) => (await window.ember.getSettings()).composerDrafts[`local::${id}`], id)).toMatchObject({ modelId: 'openai/gpt-5', variant: 'high' });
});

test('saving a note does not discard the explicit model selection', async ({ page }) => {
  await page.locator('textarea').first().fill('Save this for later');
  await page.locator('textarea').first().press('ControlOrMeta+Enter');
  await page.waitForTimeout(1000);
  await expect.poll(() => page.evaluate(async () => (await window.ember.getSettings()).composerDrafts['local::perf-0'])).toMatchObject({ text: '', modelId: 'openai/gpt-5', variant: 'high' });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Choose model' }).first()).toContainText('GPT-5');
});

const defaultAction = 'Set as default for this instance';
const savedInstanceDefault = (page: Page) => page.evaluate(async () => {
  const model = (await window.ember.getSettings()).instanceDefaults.local?.model;
  return model && `${model.providerID}/${model.modelID}`;
});

const expectNoRowDefaultControls = async (page: Page) => {
  const rows = page.getByRole('dialog', { name: 'Choose a model' }).locator('[data-model-key]');
  await expect(rows.getByRole('button', { name: defaultAction, exact: true })).toHaveCount(0);
  await expect(rows.getByText('Instance Default', { exact: true })).toHaveCount(0);
};

const expectCompactUtility = async (action: ReturnType<Page['getByRole']>, heading: ReturnType<Page['getByTestId']>) => {
  const button = await action.boundingBox();
  const row = await heading.boundingBox();
  expect(button).not.toBeNull();
  expect(row).not.toBeNull();
  // Utility, not a banner: compact and pulled to the heading's upper right.
  expect(button!.width).toBeLessThan(160);
  expect(button!.width).toBeLessThan(row!.width / 2);
  expect(button!.x + button!.width).toBeLessThanOrEqual(row!.x + row!.width + 1);
  expect(button!.x).toBeGreaterThan(row!.x + row!.width / 2);
  expect(button!.y - row!.y).toBeLessThanOrEqual(12);
};

test('setting an instance default in Details targets the hovered model, not the selected model', async ({ page }, testInfo) => {
  await captureSends(page);
  const before = await page.evaluate(async () => (await window.ember.getSettings()).composerDrafts['local::perf-0']);
  await page.getByRole('button', { name: 'Choose model' }).first().click();
  const picker = page.getByRole('dialog', { name: 'Choose a model' });
  const details = picker.getByRole('region', { name: 'Model details', exact: true });
  await expect(details).toContainText('GPT-5');
  await picker.getByRole('searchbox', { name: 'Search models' }).fill('Claude Opus');
  const row = picker.locator('[data-model-key="anthropic/claude-opus"]');
  await row.hover();
  await expect(details).toContainText('Claude Opus');
  await expectNoRowDefaultControls(page);
  // Crossing out of the list must not reset inspection to the selected GPT-5.
  await details.getByRole('button', { name: defaultAction, exact: true }).hover();
  await expect(details).toContainText('Claude Opus');
  await expectCompactUtility(details.getByRole('button', { name: defaultAction, exact: true }), details.getByTestId('model-details-heading'));
  await expect(details.getByRole('button', { name: defaultAction, exact: true })).toHaveText('Set as default');
  await page.screenshot({ path: testInfo.outputPath('instance-default-action-desktop.png') });
  const utility = details.getByRole('button', { name: defaultAction, exact: true });
  await picker.getByRole('searchbox', { name: 'Search models' }).focus();
  // Reach the utility through the dialog's normal keyboard order, then activate it.
  for (let step = 0; step < 12 && !(await utility.evaluate((element) => element === document.activeElement)); step++) {
    await page.keyboard.press('Tab');
  }
  await expect(utility).toBeFocused();
  await expect(utility).toHaveAccessibleName(defaultAction);
  await page.keyboard.press('Enter');
  await expect(details.getByText('Instance Default', { exact: true })).toBeVisible();
  await expectCompactUtility(details.getByText('Instance Default', { exact: true }), details.getByTestId('model-details-heading'));
  await expect(details.getByRole('button', { name: defaultAction, exact: true })).toHaveCount(0);
  await expect(picker).toBeVisible();
  await expectNoRowDefaultControls(page);
  await expect.poll(() => savedInstanceDefault(page)).toBe('anthropic/claude-opus');
  expect(await capturedSends(page)).toEqual([]);
  expect(await page.evaluate(async () => (await window.ember.getSettings()).composerDrafts['local::perf-0'])).toEqual(before);
  await page.screenshot({ path: testInfo.outputPath('instance-default-details-desktop.png') });
  await picker.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Choose model' }).first()).toContainText('GPT-5');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Choose model' }).first()).toContainText('GPT-5');
  await expect.poll(() => savedInstanceDefault(page)).toBe('anthropic/claude-opus');
  await page.getByRole('button', { name: 'Choose model' }).first().click();
  await picker.getByRole('searchbox', { name: 'Search models' }).fill('Claude Opus');
  await row.hover();
  await expect(details.getByText('Instance Default', { exact: true })).toBeVisible();
  await expectNoRowDefaultControls(page);
  expect(await capturedSends(page)).toEqual([]);
});

test('the compact utility stays at the heading’s upper right for a long name at a narrow window', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 700, height: 900 });
  await page.getByRole('button', { name: 'Choose model' }).first().click();
  const picker = page.getByRole('dialog', { name: 'Choose a model' });
  await picker.getByRole('searchbox', { name: 'Search models' }).fill('Claude Opus');
  await picker.locator('[data-model-key="anthropic/claude-opus"]').hover();
  const details = picker.getByRole('region', { name: 'Model details', exact: true });
  const heading = details.getByTestId('model-details-heading');
  const action = details.getByRole('button', { name: defaultAction, exact: true });
  await expectCompactUtility(action, heading);
  // A long display name wraps in the identity column; it must not push the utility off the edge.
  await details.locator('h3').evaluate((element) => {
    element.textContent = 'Claude Opus Lab Preview with an unusually long model display name';
  });
  await expectCompactUtility(action, heading);
  expect((await action.boundingBox())!.x + (await action.boundingBox())!.width)
    .toBeLessThanOrEqual((await details.boundingBox())!.x + (await details.boundingBox())!.width);
  await page.screenshot({ path: testInfo.outputPath('instance-default-utility-long-name-narrow.png') });
  await expectNoRowDefaultControls(page);
});

test('the default sentinel exposes server default Details before any provider is expanded', async ({ page }) => {
  // Match the fixture's server default, but keep the composer on the default sentinel.
  await page.evaluate(async () => {
    const settings = await window.ember.getSettings();
    await window.ember.setSettings({
      instanceDefaults: { ...settings.instanceDefaults, local: { ...settings.instanceDefaults.local, model: { providerID: 'anthropic', modelID: 'claude-sonnet' } } },
      composerDraftChanges: { 'local::perf-0': { text: '', modelId: 'default', variant: '' } },
    });
  });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Choose model' }).first()).toContainText('Server default');
  await page.getByRole('button', { name: 'Choose model' }).first().click();
  const picker = page.getByRole('dialog', { name: 'Choose a model' });
  const providers = picker.locator('button[aria-expanded]');
  await expect.poll(() => providers.count()).toBeGreaterThan(0);
  await expect(picker.locator('button[aria-expanded="true"]')).toHaveCount(1);
  await expect(picker.locator('button[aria-expanded="true"]')).toContainText('Anthropic');
  const details = picker.getByRole('region', { name: 'Model details', exact: true });
  await expect(details).toContainText('Claude Sonnet');
  await expect(details.getByText('Instance Default', { exact: true })).toBeVisible();
  await expectNoRowDefaultControls(page);
  await picker.getByRole('button', { name: 'Cancel', exact: true }).click();

  // The default row is also an inspectable model when an explicit choice is selected.
  await chooseModel(page);
  await captureSends(page);
  const before = await page.evaluate(async () => (await window.ember.getSettings()).composerDrafts['local::perf-0']);
  await page.getByRole('button', { name: 'Choose model' }).first().click();
  await expect(details).toContainText('GPT-5');
  await picker.getByRole('button', { name: 'Anthropic / Claude Sonnet (Server default)', exact: true }).hover();
  await expect(details).toContainText('Claude Sonnet');
  await details.hover();
  await expect(details.getByText('Instance Default', { exact: true })).toBeVisible();
  await expectNoRowDefaultControls(page);
  expect(await capturedSends(page)).toEqual([]);
  expect(await page.evaluate(async () => (await window.ember.getSettings()).composerDrafts['local::perf-0'])).toEqual(before);
  await picker.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Choose model' }).first()).toContainText('GPT-5');
});

test('mobile keeps the instance default action and status outside model rows while the picker stays open', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await captureSends(page);
  const before = await page.evaluate(async () => (await window.ember.getSettings()).composerDrafts['local::perf-0']);
  await page.getByRole('button', { name: 'Choose model' }).first().click();
  const picker = page.getByRole('dialog', { name: 'Choose a model' });
  await picker.getByRole('searchbox', { name: 'Search models' }).fill('Claude Opus');
  await picker.getByRole('button', { name: 'Claude Opus', exact: true }).click();
  const footer = picker.getByRole('region', { name: 'Model default', exact: true });
  await expect(footer).toContainText('Claude Opus');
  await expectNoRowDefaultControls(page);
  await expect(footer.getByRole('button', { name: defaultAction, exact: true })).toBeVisible();
  const action = await footer.getByRole('button', { name: defaultAction, exact: true }).boundingBox();
  const footerBox = await footer.boundingBox();
  expect(action!.width).toBeLessThan(160);
  expect(action!.x).toBeGreaterThan(footerBox!.x + footerBox!.width / 2);
  await page.screenshot({ path: testInfo.outputPath('instance-default-action-mobile.png') });
  await footer.getByRole('button', { name: defaultAction, exact: true }).click();
  await expect(footer.getByText('Instance Default', { exact: true })).toBeVisible();
  expect((await footer.getByText('Instance Default', { exact: true }).boundingBox())!.x).toBeGreaterThan(footerBox!.x + footerBox!.width / 2);
  await expect(footer.getByRole('button', { name: defaultAction, exact: true })).toHaveCount(0);
  await expect(picker).toBeVisible();
  await expect.poll(() => savedInstanceDefault(page)).toBe('anthropic/claude-opus');
  await expectNoRowDefaultControls(page);
  await expect.poll(async () => {
    const bounds = await picker.boundingBox();
    return bounds !== null && bounds.x >= 0 && bounds.x + bounds.width <= 390;
  }).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('instance-default-details-mobile.png') });
  expect(await capturedSends(page)).toEqual([]);
  expect(await page.evaluate(async () => (await window.ember.getSettings()).composerDrafts['local::perf-0'])).toEqual(before);
  await picker.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Choose model' }).first()).toContainText('GPT-5');
  await expect.poll(() => savedInstanceDefault(page)).toBe('anthropic/claude-opus');
  await page.getByRole('button', { name: 'Choose model' }).first().click();
  await picker.getByRole('searchbox', { name: 'Search models' }).fill('Claude Opus');
  await picker.getByRole('button', { name: 'Claude Opus', exact: true }).click();
  await expect(footer.getByText('Instance Default', { exact: true })).toBeVisible();
  await expectNoRowDefaultControls(page);
  expect(await capturedSends(page)).toEqual([]);
});
