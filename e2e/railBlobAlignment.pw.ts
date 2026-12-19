import { expect, test, type Locator, type Page } from '@playwright/test';

const rail = (page: Page) => page.getByTestId('session-rail');
const rowFor = (page: Page, title: string) =>
  rail(page)
    .locator('button')
    .filter({ has: page.locator('[data-session-title]', { hasText: title }) })
    .first();

async function fixture(page: Page, compact: boolean) {
  await page.route(/\/src\/dev\/mockPi\.ts(?:\?|$)/, async (route) => {
    const response = await route.fetch();
    const script = `
settings.compactRail = ${compact};
settings.openSessions = ['pi:hearth::15'];
settings.activeSession = 'pi:hearth::15';
`;
    await route.fulfill({ response, body: (await response.text()) + script });
  });
  await page.goto('/?noDock');
}

async function expectRowGeometry(row: Locator, expectedSize: number) {
  await row.scrollIntoViewIfNeeded();
  await expect(row.locator('.blob').first()).toHaveCSS('width', `${expectedSize}px`);
  await row.hover();
  const root = row.locator('..');
  const actions = (await root.locator('[data-rail-actions]').boundingBox())!;
  const rowBox = (await row.boundingBox())!;
  expect(
    actions.y,
    'hover actions overlay the top-right corner of the row without reserved headroom',
  ).toBeGreaterThanOrEqual(rowBox.y);
  expect(
    actions.x + actions.width,
    'hover actions stay within the right edge of the row',
  ).toBeLessThanOrEqual(rowBox.x + rowBox.width + 1);

  const wrapper = (await row.locator('[data-session-key]').boundingBox())!;
  const blob = (await row.locator('.blob').first().boundingBox())!;
  const text = (await row.locator('[data-rail-text]').boundingBox())!;
  expect(Math.round(blob.width)).toBe(expectedSize);
  expect(Math.round(blob.height)).toBe(expectedSize);
  expect(Math.round(wrapper.height)).toBe(expectedSize);

  const textCenterY = text.y + text.height / 2;
  const wrapperCenterY = wrapper.y + wrapper.height / 2;
  const blobCenterY = blob.y + blob.height / 2;
  expect(
    Math.abs(wrapperCenterY - textCenterY),
    `wrapper center (${wrapperCenterY}) must match text center (${textCenterY}) within 2px`,
  ).toBeLessThanOrEqual(2);
  expect(
    Math.abs(blobCenterY - textCenterY),
    `blob center (${blobCenterY}) must match text center (${textCenterY}) within 2px`,
  ).toBeLessThanOrEqual(2);
}

for (const compact of [false, true]) {
  test(`session rows stay vertically centered across all blob sizes (compact ${compact})`, async ({ page }) => {
    test.setTimeout(90_000);
    await fixture(page, compact);
    await expect(rowFor(page, 'Habit onboarding QA')).toBeVisible();

    const sizes = [
      ['Standard', compact ? 40 : 55],
      ['Large', compact ? 50 : 69],
      ['Extra large', compact ? 60 : 83],
    ] as const;

    for (const [label, expectedPixels] of sizes) {
      if (label !== 'Standard') {
        await page.getByRole('button', { name: 'Settings', exact: true }).click();
        await page.getByRole('tab', { name: 'Appearance', exact: true }).click();
        await page.getByRole('button', { name: `${label} avatars`, exact: true }).click();
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog')).toHaveCount(0);
      }

      // Standard short row + row with Needs input badge
      await expectRowGeometry(rowFor(page, 'Habit onboarding QA'), expectedPixels);
      await expectRowGeometry(rowFor(page, 'Wire the pi mock'), expectedPixels);

      await expectRowGeometry(rowFor(page, 'Remote access hardening'), expectedPixels);

      // The active identity stays in the rail and repeats in the chat header on desktop.
      const selected = rail(page).locator('button[aria-current="true"]');
      await expectRowGeometry(selected, expectedPixels);
      const header = page.locator('main[data-session-key="pi:hearth::15"] header');
      const name = await selected.locator('[data-session-title]').innerText();
      const title = (await header.getByText(name, { exact: true }).boundingBox())!;
      const blob = (await header.locator('.blob').boundingBox())!;
      expect(Math.abs(blob.y + blob.height / 2 - (title.y + title.height / 2))).toBeLessThanOrEqual(2);

      if (label === 'Standard') {
        await page.screenshot({ path: `/tmp/ember-rail-alignment-${compact ? 'compact' : 'normal'}.png` });
      }
    }
  });
}
