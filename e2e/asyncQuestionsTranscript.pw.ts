import { expect, test } from '@playwright/test';

test('a pending question can be answered inline without overlapping unread navigation', async ({ page }) => {
  await page.goto('/?fixture=async-questions&askReceipt');
  await page.getByRole('button', { name: /Crew: auth refactor/ }).first().click();
  await page.setViewportSize({ width: 390, height: 540 });
  const chat = page.locator('main[data-session-key="pi:hearth::16"]');
  const message = chat.locator('[data-message-id="e100"]');
  await expect(message).toContainText('Which release channel should get the preview?');
  await expect(message).not.toContainText(/182818|"created"|conversationId/);
  const choice = message.getByRole('button', { name: 'Canary channel', exact: true });
  await choice.click();
  const send = message.getByRole('button', { name: 'Send', exact: true });
  await expect(send).toBeEnabled();
  await send.scrollIntoViewIfNeeded();
  const banner = await chat.locator('[data-unread-navigation]').boundingBox();
  if (banner) expect((await send.boundingBox())!.y).toBeGreaterThanOrEqual(banner.y + banner.height);
  const latest = chat.getByRole('button', { name: 'Jump to latest' });
  if (await latest.isVisible()) {
    const history = (await chat.getByLabel('Conversation history', { exact: true }).boundingBox())!;
    expect((await latest.boundingBox())!.y).toBeGreaterThanOrEqual(history.y + history.height - 1);
  }
  await send.click();
  await expect(message).toContainText('Answered');
  await expect(message).toContainText('Canary channel');
});
