import { test, expect } from '@playwright/test';

test('a lost answer response cannot replay a saved answer or resume a stopped task', async ({ page }) => {
  await page.goto('/?fixture=async-questions');
  await page.getByRole('button', { name: /Crew: auth refactor/ }).first().click();
  const leader = page.locator('main[data-session-key="pi:hearth::16"]');
  await leader.getByRole('tab', { name: /Questions/ }).click();
  const row = leader.getByRole('tabpanel', { name: /Questions/ }).locator('article').filter({ hasText: 'Keep the migration backup?' });
  await row.getByRole('button', { name: 'Answer', exact: true }).click();
  const answer = leader.locator('[data-question-answer-composer]');
  await answer.getByRole('button', { name: 'Keep', exact: true }).click();
  await page.evaluate(() => {
    const original = window.ember.piRequest!.bind(window.ember);
    const calls: unknown[] = [];
    Object.assign(window, { answerRequests: calls });
    window.ember.piRequest = async <T = unknown>(instance: string, path: string, init?: { method?: string; body?: unknown }) => {
      const response = await original<T>(instance, path, init);
      if (path.startsWith('/questions/81/') && init?.method === 'POST') {
        calls.push(init.body);
        if (calls.length === 1) return { ok: false, status: 503, error: 'Kiln response lost' };
      }
      return response;
    };
  });
  await answer.getByRole('button', { name: 'Send answer', exact: true }).click();
  await expect(row).toContainText('Sent · held on the host');
  await expect(row.getByRole('button', { name: /Resume|Withdraw answer|Retry answer/ })).toHaveCount(0);
  await expect(answer.getByRole('button', { name: 'Gradual', exact: true })).toBeVisible();
  await expect(answer.getByRole('button', { name: 'Send answer' })).toBeDisabled();
  expect(await page.evaluate(() => (window as unknown as { answerRequests: unknown[] }).answerRequests)).toHaveLength(1);
});

test('legacy questions and approvals remain blocking in the mixed fixture', async ({ page }) => {
  await page.goto('/?fixture=async-questions');
  await page.getByRole('button', { name: /Dataset shortlist/ }).first().click();
  const dataset = page.locator('main[data-session-key="pi:hearth::13"]');
  await expect(dataset.getByText('The bot has a question', { exact: true })).toBeVisible();
  await expect(dataset.getByRole('button', { name: 'Answer', exact: true })).toBeVisible();
  await expect(dataset.getByRole('tab', { name: /Questions/ })).toHaveCount(0);
  await page.getByRole('button', { name: /Wire the pi mock/ }).first().click();
  await expect(page.getByRole('button', { name: /^Allow(?: once)?$/ })).toBeVisible();
});
