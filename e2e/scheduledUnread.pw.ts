import { expect, test } from '@playwright/test';

test('the schedule example opens a separate editable draft without sending or replacing a new bot draft', async ({ page }) => {
  await page.goto('/?fixture=empty-schedule');
  const draft = page.getByRole('textbox', { name: 'Message your bot' });
  const newBot = page.getByRole('button', { name: 'New bot', exact: true }).first();
  const example = async () => {
    await page.getByRole('button', { name: /^Scheduled/ }).click();
    await page.getByRole('button', { name: /Try an editable example/ }).click();
  };
  await newBot.click();
  await draft.fill('A separate unsent idea');
  await example();
  await expect(draft).toHaveValue(/Every Monday at 9 am/);
  await draft.fill('Every Thursday at noon, review pending changes.');
  await newBot.click();
  await expect(draft).toHaveValue('A separate unsent idea');
  await example();
  await expect(draft).toHaveValue(/Every Thursday/);
  await expect(page.locator('main[data-session-key]')).toHaveCount(0);
});

for (const fixture of ['', '?fixture=scheduled-archived']) {
  test(`scheduled unread survives navigation and reload, then clears on acknowledgement ${fixture}`, async ({ page }) => {
    await page.goto(`/${fixture}`);
    await expect(page.getByTestId('rail-scheduled-plan')).toHaveCount(0);
    await expect(page.getByTestId('scheduled-count')).toHaveText('1');
    const marks = () => page.evaluate(() => window.ember.getSettings().then(s => s.readMarks));
    const before = await marks();
    await page.getByRole('button', { name: 'Scheduled — runs and recurring plans' }).click();
    await expect(page.getByTestId('scheduled-count')).toHaveText('1');
    expect(await marks()).toEqual(before);
    await page.reload();
    await page.getByRole('button', { name: 'Scheduled — runs and recurring plans' }).click();
    await page.getByTestId('scheduled-run-row').getByRole('button', { name: 'Remote access hardening', exact: true }).click();
    const column = page.locator('main[data-session-key="pi:hearth::11"]');
    await expect(column.getByRole('button', { name: /New unread messages/ })).toBeVisible();
    await expect(page.getByTestId('scheduled-count')).toHaveText('1');
    expect(await marks()).toEqual(before);
    await page.screenshot({ path: `/tmp/ember-scheduled-unread${fixture ? '-archived' : ''}.png` });
    await column.getByRole('button', { name: 'Mark this message as read', exact: true }).click();
    await expect(page.getByTestId('scheduled-count')).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId('rail-scheduled-plan')).toHaveCount(0);
    await expect(page.getByTestId('scheduled-count')).toHaveCount(0);
  });
}
