import { expect, test } from '@playwright/test';

for (const theme of ['stone', 'graphite']) {
  test(theme + ' privacy finale is readable, linked and cannot bypass model setup', async ({ page }, testInfo) => {
    await page.addInitScript((theme) => localStorage.setItem('ember-pi-read-state', JSON.stringify({ theme })), theme);
    await page.goto('/?fixture=onboarding&noDock');
    const wizard = page.getByTestId('onboarding');
    const privacy = wizard.getByRole('button', { name: /Yours to use/ });
    await expect(privacy).toBeDisabled();
    await wizard.getByRole('button', { name: /Choose an AI/ }).click();
    const model = wizard.getByLabel('Default model for');
    await expect.poll(() => model.locator('option').count()).toBeGreaterThan(1);
    await model.selectOption({ index: 1 });
    await expect(privacy).toBeDisabled();
    await wizard.getByRole('button', { name: /Pick a workspace/ }).click();
    await wizard.getByRole('button', { name: 'Use workspace' }).click();
    await expect(wizard.getByRole('heading', { name: 'Free, open source, and private.' })).toBeVisible();
    await expect(wizard).toContainText('Your chosen AI provider receives');
    await expect(wizard).toContainText(/only checks GitHub.*when you ask or turn on automatic checks/);
    await expect(wizard).toContainText(/local records.*sent to us/s);
    await expect(wizard.getByRole('button', { name: 'Back', exact: true })).toBeInViewport();
    await page.evaluate(() => {
      const opened: string[] = [];
      Object.assign(window, { privacyOpened: opened });
      window.ember.openExternal = async url => { opened.push(url); };
    });
    await wizard.getByRole('link', { name: 'Em', exact: true }).click();
    await wizard.getByRole('link', { name: 'mail@emtbh.com', exact: true }).click();
    expect(await page.evaluate(() => (window as unknown as { privacyOpened: string[] }).privacyOpened))
      .toEqual(['https://x.com/em_tbh', 'mailto:mail@emtbh.com']);
    await expect(wizard.getByRole('button', { name: 'Finish', exact: true })).toBeEnabled();
    await page.screenshot({ path: testInfo.outputPath(theme + '-final.png'), fullPage: true });
    await wizard.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(wizard.getByRole('heading', { name: 'Where does your work live?' })).toBeVisible();
  });
}
