import { expect, test } from '@playwright/test';

test('a repeating history page cannot replace the open chat, but a complete retry can', async ({ page }) => {
  await page.goto('/?noDock');
  const row = page.getByTestId('session-rail').getByRole('button', { name: /Habit onboarding QA/ });
  await row.click();
  const column = page.locator('main[data-session-key="pi:hearth::10"]');
  const first = column.locator('[data-message-id="e1"]');
  const last = column.locator('[data-message-id="e2"]');
  await expect(first).toBeVisible();
  await expect(last).toBeVisible();
  await page.evaluate(() => {
    const original = window.ember.piRequest!;
    let pages = 0;
    window.ember.piRequest = async <T,>(instance: string, path: string, init?: { method?: string; body?: unknown }) => {
      const url = new URL(path, location.origin);
      if (url.pathname !== '/conversations/10/entries' || url.searchParams.get('limit') !== '100') {
        return original<T>(instance, path, init);
      }
      const page = await original<{ entries: unknown[] }>(instance, '/conversations/10/entries?limit=1');
      // The first three walks get the same page again without a continuation cursor.
      const data = ++pages <= 6 && pages % 2 === 1 ? { ...page.data, next: { before: 2 } } : { entries: page.data.entries };
      return { ...page, data: data as T };
    };
  });
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Reload session' }).click();
  const retry = column.getByRole('button', { name: 'Load them', exact: true });
  await expect(retry).toBeVisible();
  await expect(first).toBeVisible();
  await expect(last).toHaveCount(1);
  for (let attempt = 0; attempt < 2; attempt++) {
    await retry.click();
    await expect(first).toBeVisible();
  }
  await expect(column.getByText(/Earlier messages can't be loaded/)).toBeVisible();
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect(first).toHaveCount(0);
  await expect(last).toHaveCount(1);
});
