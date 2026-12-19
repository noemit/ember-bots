import { expect, test, type Page } from '@playwright/test';

const chat = (page: Page) => page.locator('main[data-session-key="pi:hearth::10"]');
const stored = (page: Page) => page.evaluate(() => window.ember.getSettings());

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (localStorage.getItem('ember-pi-read-state')) return;
    localStorage.setItem('ember-pi-read-state', JSON.stringify({
      snoozedSessions: ['pi:hearth::10', 'pi:hearth::13'],
      mutedSessions: ['pi:hearth::10'],
    }));
  });
});

async function openHabit(page: Page) {
  await page.goto('/?noDock');
  await page.locator('aside').getByRole('button', { name: /Habit onboarding QA/ }).first().click();
  await expect(chat(page)).toBeVisible();
}

test('old sidebar preferences do not hide chats, change mute or acknowledge messages', async ({ page }) => {
  await openHabit(page);
  const before = await stored(page);
  expect(before).not.toHaveProperty('snoozedSessions');
  expect(before.mutedSessions).toContain('pi:hearth::10');
  await expect(page.getByRole('button', { name: /snooze/i })).toHaveCount(0);
  const draft = chat(page).getByRole('textbox', { name: 'Message your bot', exact: true });
  await draft.fill('Keep this for later');
  await page.locator('aside').getByRole('button', { name: /Screenshot review/ }).click();
  await page.getByRole('searchbox', { name: 'Search sessions' }).fill('Habit onboarding');
  const row = page.locator('aside').getByRole('button', { name: /Habit onboarding QA/ });
  await expect(row).toHaveCount(1);
  await row.click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Unmute session' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /snooze/i })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await row.click();
  await expect(draft).toHaveValue('Keep this for later');
  const after = await stored(page);
  expect(after.readMarks).toEqual(before.readMarks);
  expect(after.mutedSessions).toEqual(before.mutedSessions);
});

test('Hide and Undo still preserve read and notification preferences', async ({ page }) => {
  await openHabit(page);
  const before = await stored(page);
  await chat(page).getByRole('button', { name: 'Hide session', exact: true }).click();
  await expect(chat(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.locator('aside').getByRole('button', { name: /Habit onboarding QA/ })).toBeVisible();
  expect((await stored(page)).mutedSessions).toEqual(before.mutedSessions);
  expect((await stored(page)).readMarks).toEqual(before.readMarks);
});

for (const mode of ['normal', 'wide', 'mini', 'mobile'] as const) {
  test(`a previously set-aside chat opens directly from the ${mode} rail`, async ({ page }) => {
    await openHabit(page);
    if (mode === 'wide') await page.getByRole('button', { name: 'Widen the session list', exact: true }).click();
    if (mode === 'mini') {
      await page.getByRole('button', { name: 'Widen the session list', exact: true }).click();
      await page.getByRole('button', { name: 'Collapse the session list', exact: true }).click();
    }
    if (mode === 'mobile') {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole('button', { name: 'Toggle sessions sidebar', exact: true }).click();
    }
    const rail = page.getByTestId('session-rail');
    const row = rail.getByRole('button', { name: /Dataset shortlist/ });
    await expect(row).toHaveCount(1);
    await expect(rail.getByRole('button', { name: /snooze/i })).toHaveCount(0);
    await row.press('Enter');
    await expect(page.locator('main[data-session-key="pi:hearth::13"]')).toBeVisible();
  });
}
