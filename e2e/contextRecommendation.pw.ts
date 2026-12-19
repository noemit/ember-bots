import { expect, test, type Page } from '@playwright/test';

// Drive only the in-memory dev bridge: no provider credentials, host or paid model calls.
const snapshot = (page: Page, tokens: number, epoch = 'initial', busy = false) =>
  page.evaluate(async ({ tokens, epoch, busy }) => {
    // Vite serves this dev module; importing it returns the same bridge instance App uses.
    const path = performance.getEntriesByType('resource').find(r => r.name.includes('/src/dev/mockPi.ts'))!.name;
    const { mockInternals } = await import(/* @vite-ignore */ path);
    mockInternals.setCurrentContext(10, tokens, epoch, busy, tokens);
  }, { tokens, epoch, busy });

const calls = (page: Page) => page.evaluate(async () => {
  const path = performance.getEntriesByType('resource').find(r => r.name.includes('/src/dev/mockPi.ts'))!.name;
  return (await import(/* @vite-ignore */ path)).mockInternals.contextCompactionCalls.length as number;
});

test('large context stays quiet through updates, including during a turn and after a summary', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /Habit onboarding QA/ }).first().click();
  const column = page.locator('main[data-session-key="pi:hearth::10"]');
  const advice = column.getByRole('region', { name: 'Context recommendation' });
  const footer = column.locator('.safe-composer');
  await expect(footer).toBeVisible();
  const initialHeight = await footer.evaluate((element) => element.getBoundingClientRect().height);
  const draft = column.getByRole('textbox', { name: /Message your bot|Queue a follow-up message/ });
  await draft.fill('Keep this for later');
  for (const count of [99_999, 100_000, 150_000, 20_000, 130_000]) {
    await snapshot(page, count, count === 20_000 ? 'after-compaction' : 'initial', count === 150_000);
    // Each event triggers the normal REST summary refresh, like repeated polls.
    await page.waitForTimeout(400);
    await expect(advice).toHaveCount(0);
    await expect(column.locator('[data-context-meter]')).toHaveCount(0);
    await expect(column.getByText('Summary saved')).toHaveCount(0);
    await expect(draft).toHaveValue('Keep this for later');
  }
  expect(await footer.evaluate((element) => element.getBoundingClientRect().height)).toBeCloseTo(initialHeight, 0);
  expect(await calls(page)).toBe(0);
});

test('large old chat → new draft → first request never inherits usage or promises to compact instructions', async ({ page }, testInfo) => {
  await page.goto('/?noDock');
  await page.getByRole('button', { name: /Habit onboarding QA/ }).first().click();
  await snapshot(page, 140_000);
  await expect(page.getByRole('region', { name: 'Context recommendation' })).toHaveCount(0);
  await page.getByRole('button', { name: 'New bot', exact: true }).first().click();
  await expect(page.getByRole('button', { name: 'New bot project' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Context recommendation' })).toHaveCount(0);
  await expect(page.locator('[data-context-meter]')).toHaveCount(0);
  const composer = page.locator('textarea').first();
  await composer.fill('Hello from a brand-new chat');
  await composer.press('Enter');
  const column = page.locator('main[data-session-key]').first();
  await expect(column.getByRole('log', { name: 'Conversation' })).toContainText('Hello! ember-harness is listening.');
  await expect(page.getByRole('region', { name: 'Context recommendation' })).toHaveCount(0);
  // A first request can have a huge instruction/tool prefix. The summary is high, but history is zero.
  const id = Number((await column.getAttribute('data-session-key'))!.split('::')[1]);
  await page.evaluate(async (id) => {
    const path = performance.getEntriesByType('resource').find(r => r.name.includes('/src/dev/mockPi.ts'))!.name;
    (await import(/* @vite-ignore */ path)).mockInternals.setCurrentContext(id, 140_000, 'initial', true, 0);
  }, id);
  const advice = column.getByRole('region', { name: 'Context recommendation' });
  await expect(advice).toHaveCount(0);
  await column.screenshot({ path: testInfo.outputPath('first-request-instructions-after.png') });
  expect(await calls(page)).toBe(0);
  // Removing the snapshot on a loading/older host does not resurrect any previous count.
  await page.evaluate(async (id) => {
    const path = performance.getEntriesByType('resource').find(r => r.name.includes('/src/dev/mockPi.ts'))!.name;
    (await import(/* @vite-ignore */ path)).mockInternals.setCurrentContext(id, undefined);
  }, id);
  await expect(advice).toHaveCount(0);
});

test('model switches and missing/loading windows never invent a ratio or a compaction reason', async ({ page }) => {
  await page.goto('/?noDock');
  await page.getByRole('button', { name: /Habit onboarding QA/ }).first().click();
  const column = page.locator('main[data-session-key="pi:hearth::10"]');
  await snapshot(page, 90_000);
  const advice = column.getByRole('region', { name: 'Context recommendation' });
  await expect(advice).toHaveCount(0); // million-token model: reminder ceiling is 100k
  // Override just the mock catalogue response, then drive the real model refresh/selection path.
  await page.evaluate(() => {
    const original = window.ember.piRequest;
    window.ember.piRequest = async (...args: Parameters<typeof original>) => {
      const response = await original(...args);
      if (args[1] === '/models' && response.ok) {
        const data = response.data as { models: { id: string; contextWindow?: number }[] };
        data.models = data.models.map(model => ({ ...model, contextWindow: model.id === 'deepseek-v4.1-flash' ? 100_000 : 0 }));
      }
      return response;
    };
  });
  await column.getByRole('button', { name: 'Choose model' }).click();
  const picker = page.getByRole('dialog', { name: 'Choose a model' });
  await picker.getByRole('searchbox', { name: 'Search models' }).fill('DeepSeek');
  await picker.getByRole('button', { name: 'DeepSeek V4.1 Flash', exact: true }).click();
  await picker.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(advice).toHaveCount(0);
  await column.getByRole('button', { name: 'Choose model' }).click();
  await picker.getByRole('searchbox', { name: 'Search models' }).fill('GLM');
  await picker.getByRole('button', { name: 'GLM-5.3 Flash', exact: true }).first().click();
  await picker.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(advice).toHaveCount(0); // zero/unknown window retains conservative 100k ceiling
  await snapshot(page, 140_000);
  await expect(advice).toHaveCount(0);
  expect(await calls(page)).toBe(0);
});
