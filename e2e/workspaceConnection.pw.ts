import { expect, test } from '@playwright/test';

const activeHeader = 'main[data-session-key] header[data-active="true"]';
test('the active bot stays in the list, replies are unboxed, and chat drafts survive handovers', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await expect(page.locator(activeHeader)).toContainText('Crew: auth refactor');
  const rail = page.getByTestId('session-rail');
  const selected = rail.locator('button[aria-current="true"]');
  await expect(selected).toContainText('Crew: auth refactor');
  const names = await rail.locator('[data-session-title]').allTextContents();
  expect(names).toContain('Habit onboarding QA');
  expect(names.indexOf('Remote access hardening')).toBeGreaterThan(names.indexOf('Habit onboarding QA'));
  await page.getByRole('button', { name: /Habit onboarding QA/ }).first().click();
  await expect(selected).toContainText('Habit onboarding QA');
  const column = page.locator('main[data-session-key="pi:hearth::10"]');
  await expect(column.locator('[data-composer-identity]')).toHaveCount(0);
  const context = page.locator(activeHeader);
  await expect(context).toContainText('habit');
  await expect(context).toContainText('ember-harness (mock)');

  const reply = column.locator('.conversation-prose').filter({ hasText: 'step counter shows' });
  await expect(reply).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(reply).toHaveCSS('font-size', '14px');
  const input = column.locator('textarea');
  await input.fill('A thought held for Habit');
  const identity = await selected.boundingBox();
  await input.fill('A thought held for Habit\n' + 'More to consider.\n'.repeat(7));
  await expect.poll(async () => (await column.locator('[data-connection-composer]').boundingBox())!.height).toBeGreaterThan(170);
  expect(await selected.boundingBox()).toEqual(identity);
  await page.getByRole('button', { name: /Remote access hardening/ }).first().click();
  await expect(selected).toContainText('Remote access hardening');
  await expect(context).toContainText('channels');
  await expect(context).not.toContainText('habit');
  await page.getByRole('button', { name: /Habit onboarding QA/ }).first().click();
  await expect(column.locator('textarea')).toHaveValue(/A thought held for Habit/);
  // Interrupt another handover; the final selection must own both composer and identity.
  await page.getByRole('button', { name: /Remote access hardening/ }).first().click();
  await page.getByRole('button', { name: /Screenshot review/ }).first().click();
  await expect(selected).toContainText('Screenshot review');
  await expect(page.locator('[data-connection-composer]')).toHaveCount(1);
  await expect(context).toContainText('Screenshot review');
  await expect(rail.locator('[data-session-title]')).toHaveText(names);
  await expect(page.getByText('You’re talking to', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: '/tmp/ember-connected-workspace.png' });
  expect(errors).toEqual([]);
});

test('conversation size persists and mobile retains its composer identity', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('tab', { name: 'Appearance' }).click();
  await page
    .getByRole('group', { name: 'Chat text size', exact: true })
    .getByRole('button', { name: 'Large', exact: true })
    .click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /Habit onboarding QA/ }).first().click();
  const reply = page.locator('main[data-session-key="pi:hearth::10"] .conversation-prose').filter({ hasText: 'step counter shows' });
  await expect(reply).toHaveCSS('font-size', '16px');
  await page.reload();
  await page.getByRole('button', { name: /Habit onboarding QA/ }).first().click();
  // Large is 16px; the previous build stored the literal 18, which now maps to Large as well.
  await expect(reply).toHaveCSS('font-size', '16px');
  await page.setViewportSize({ width: 430, height: 900 });
  await expect(page.locator('[data-connection-composer]')).toHaveCount(0);
  await expect(page.locator('main[data-session-key="pi:hearth::10"] [data-composer-identity]')).toContainText('Habit onboarding QA');
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
});

test('split columns keep their own composers and reduced motion uses a still handover', async ({ page }) => {
  await page.goto('/?threads');
  const selected = page.getByTestId('session-rail').locator('button[aria-current="true"]');
  await expect(selected).toContainText('Crew: auth refactor');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('tab', { name: 'Conversations' }).click();
  await page.getByRole('button', { name: 'Split view', exact: true }).click();
  await page.keyboard.press('Escape');
  const leader = page.locator('main[data-session-key="pi:hearth::16"]');
  await page.getByRole('button', { name: /Habit onboarding QA/ }).first().click();
  await expect(page.locator('main[data-session-key]')).toHaveCount(2);
  await expect(selected).toContainText('Habit onboarding QA');
  await expect(page.locator(activeHeader)).toContainText('Habit onboarding QA');
  await expect(page.locator('[data-connection-composer]')).toHaveCount(1);
  await expect(leader.locator('[data-composer-identity]')).toContainText('Crew: auth refactor');
  await page.screenshot({ path: '/tmp/ember-layout-split.png' });
  // Inspecting a worker must not add a workspace column or hand over the connected identity.
  await leader.getByRole('button', { name: 'Parse config', exact: true }).click();
  await expect(page.getByTestId('thread-session-modal')).toBeVisible();
  await expect(selected).toContainText('Habit onboarding QA');
  await expect(page.locator('main[data-session-key]')).toHaveCount(3);
  await page.keyboard.press('Escape');
  await expect(page.locator('main[data-session-key]')).toHaveCount(2);
  await expect(page.locator(activeHeader)).toContainText('Habit onboarding QA');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('button', { name: /Crew: auth refactor/ }).first().click();
  await expect(selected).toContainText('Crew: auth refactor');
  await expect(page.locator(activeHeader)).toContainText('Crew: auth refactor');
  await expect(page.locator('[data-connection-trace]')).toHaveCSS('animation-name', 'none');
  await expect(selected.locator('.blob').first()).toHaveCSS('transform', 'none');
});

test('trays sit above the composer without moving the input or active bot', async ({ page }) => {
  await page.goto('/?threads');
  await page.getByRole('button', { name: /Crew: auth refactor/ }).first().click();
  const column = page.locator('main[data-session-key="pi:hearth::16"]');
  const band = column.locator('[data-connection-composer]');
  const extras = column.locator('[data-composer-extras]');
  await expect(extras.getByRole('tab', { name: /^Helpers/ })).toBeVisible();
  await expect(band.getByRole('tab')).toHaveCount(0);
  const expanded = (await band.boundingBox())!;
  const above = (await extras.boundingBox())!;
  expect(above.y + above.height).toBeLessThanOrEqual(expanded.y + 1);
  const selected = page.getByTestId('session-rail').locator('button[aria-current="true"]');
  await expect(selected).toContainText('Crew: auth refactor');
  const identity = (await selected.boundingBox())!;
  const input = band.getByRole('textbox', { name: 'Message your bot' });
  const expandedInput = (await input.boundingBox())!;
  await extras.getByRole('button', { name: 'Fold the composer trays' }).click();
  await expect.poll(async () => (await extras.boundingBox())!.height).toBeLessThan(above.height - 10);
  expect(Math.abs((await band.boundingBox())!.height - expanded.height)).toBeLessThan(2);
  expect(Math.abs((await input.boundingBox())!.y - expandedInput.y)).toBeLessThan(2);
  expect(await selected.boundingBox()).toEqual(identity);
});

for (const mode of ['normal', 'wide', 'mini'] as const) {
  for (const reducedMotion of ['no-preference', 'reduce'] as const) {
    test(`composer resizing keeps the ${mode} rail identity in its row (${reducedMotion})`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion });
      await page.goto('/');
      await page.getByRole('button', { name: /Habit onboarding QA/ }).first().click();
      if (mode !== 'normal') await page.getByRole('button', { name: 'Widen the session list', exact: true }).click();
      if (mode === 'mini') await page.getByRole('button', { name: 'Collapse the session list', exact: true }).click();
      const input = page.locator('main[data-session-key="pi:hearth::10"] textarea');
      const band = page.locator('[data-connection-composer]');
      const selected = page.getByTestId('session-rail').locator('button[aria-current="true"]');
      await expect(selected).toHaveAccessibleName(/Habit onboarding QA/);
      const avatar = selected.locator('.blob').first();
      await avatar.scrollIntoViewIfNeeded();
      const initialAvatar = (await avatar.boundingBox())!;
      const assertGeometry = async () => {
        await expect(page.locator(activeHeader)).toContainText('Habit onboarding QA');
        expect(await band.evaluate(footer => (footer.querySelector('[data-composer-surface]') as HTMLElement).offsetParent === footer)).toBe(true);
        // The active avatar stays in the normal list. Its own row can move when a send
        // changes recency, but growing the input must not move it or cover a neighbour.
        await expect.poll(() => selected.evaluate(row => {
          const a = row.querySelector('.blob')!.getBoundingClientRect();
          const bounds = row.getBoundingClientRect();
          if (a.top < bounds.top || a.bottom > bounds.bottom) return false;
          return ![...document.querySelectorAll('[data-rail-scroll] .blob')].some(node => {
            if (row.contains(node)) return false;
            const other = node.getBoundingClientRect();
            return other.left < a.right && other.right > a.left && other.top < a.bottom && other.bottom > a.top;
          });
        })).toBe(true);
        expect((await avatar.boundingBox())!.width).toBe(initialAvatar.width);
      };
      await assertGeometry();
      const initialHeight = (await band.boundingBox())!.height;
      for (let cycle = 0; cycle < 3; cycle++) {
        // Wait for the previous send's recency reorder before measuring the next resize.
        await selected.click({ trial: true });
        const before = (await avatar.boundingBox())!;
        await input.fill('More to consider.\n'.repeat(9));
        await expect.poll(async () => (await band.boundingBox())!.height).toBeGreaterThan(initialHeight + 100);
        await assertGeometry();
        expect(Math.abs((await avatar.boundingBox())!.y - before.y)).toBeLessThan(2);
        if (cycle === 1) {
          await input.press('Enter');
          await expect(input).toHaveValue('');
        } else {
          await input.fill('A short thought');
        }
        await expect.poll(async () => (await band.boundingBox())!.height).toBeLessThan(initialHeight + 2);
        await assertGeometry();
      }
      await page.screenshot({ path: `/tmp/ember-rail-resize-${mode}-${reducedMotion}.png` });
    });
  }
}
