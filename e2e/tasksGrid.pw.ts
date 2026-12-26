import { expect, test } from '@playwright/test';

test('helpers stack in full-width rows, including inactive chats, with independent 44px controls', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1500, height: 1000 });
  await page.goto('/e2e/fixtures/tasks-grid.html');
  const pane = page.locator('#fixture-pane');
  const list = pane.getByRole('list', { name: /Helper chats/ });
  const tab = pane.getByRole('tab', { name: /^Helpers/ });
  await expect(pane.getByRole('button', { name: /inactive helpers/i })).toHaveCount(0);
  await tab.click();
  await expect(tab).toHaveAttribute('aria-expanded', 'false');
  await tab.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Show inactive helpers (3)' }).click();
  await expect(tab).toHaveAttribute('aria-expanded', 'true');
  const history = pane.getByRole('list', { name: 'Inactive Helpers', exact: true });
  await expect(history.locator('[data-crew-brick]').first()).toBeInViewport();
  await expect(history.locator('[data-worker-status="done"] [data-tray-meta]')).toHaveText('Completed');
  await expect(history.locator('[data-worker-status="idle"] [data-tray-meta]')).toHaveText(['Inactive', 'Inactive']);
  await expect(list.locator('details')).toHaveCount(0);
  await expect(list).not.toContainText('Screenshots captured');
  await expect(pane.locator('[data-crew-brick]')).toHaveCount(12);
  await expect(pane.locator('[data-thread-depth="3"]')).toContainText('via Legacy parent');
  for (const width of [390, 420, 480, 720, 1040]) {
    await pane.evaluate((node, width) => { node.style.width = width + 'px'; }, width);
    await expect.poll(() => list.evaluate((el) => {
      const rows = [...el.querySelectorAll('[data-crew-brick]')].map(row => row.getBoundingClientRect());
      return rows.every((row, index) => row.width === el.clientWidth && row.height <= 52 &&
        (!index || row.top >= rows[index - 1].bottom - 1));
    })).toBe(true);
    const dimensions = await list.locator('button:visible').evaluateAll((buttons) => buttons.map((button) => {
      const rect = button.getBoundingClientRect();
      return { name: button.getAttribute('aria-label') ?? button.textContent, w: rect.width, h: rect.height };
    }));
    for (const dimension of dimensions) {
      expect(Math.round(dimension.w * 100) / 100, String(dimension.name)).toBeGreaterThanOrEqual(44);
      expect(Math.round(dimension.h * 100) / 100, String(dimension.name)).toBeGreaterThanOrEqual(44);
    }
    const first = list.locator(':scope > [data-crew-brick]').first();
    await first.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('tasks-' + width + '.png'), clip: { x: 0, y: 0, width: width + 32, height: 365 } });
    await history.getByRole('button', { name: 'Capture narrow pane screenshots', exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('tasks-' + width + '-history.png'), clip: { x: 0, y: 0, width: width + 32, height: 365 } });
    expect(await list.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  }
  const yolo = pane.getByRole('button', { name: 'Turn off YOLO mode for Review provider connection recovery', exact: true });
  await yolo.focus();
  await expect(yolo).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(pane.getByRole('button', { name: 'Turn on YOLO mode for Review provider connection recovery', exact: true })).toHaveAttribute('aria-pressed', 'false');
  // Focus and actions use the existing callback, not any conversation API.
  const nested = pane.locator('[data-thread-depth="3"] button').first();
  await nested.focus();
  await expect(nested).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('output')).toHaveText('Legacy nested question still reachable');
  await tab.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Hide inactive helpers (3)' }).click();
  await expect(history).toBeHidden();
  await tab.press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Show inactive helpers (3)' }).focus();
  await page.keyboard.press('Enter');
  await expect(history).toBeVisible();
  await history.getByRole('button', { name: 'Capture narrow pane screenshots', exact: true }).click();
  await expect(page.locator('output')).toHaveText('Capture narrow pane screenshots');
});


test('helpers fit a 390px mobile viewport with no horizontal overflow', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/e2e/fixtures/tasks-grid.html');
  const pane = page.locator('#fixture-pane');
  await pane.evaluate((node) => { node.style.width = '100%'; });
  expect(await pane.evaluate((node) => node.getBoundingClientRect().width)).toBe(358);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('tasks-mobile-390.png') });
  await pane.getByRole('tab', { name: /^Helpers/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Show inactive helpers (3)' }).click();
  await expect(pane.getByRole('button', { name: 'Capture narrow pane screenshots', exact: true })).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath('helpers-mobile-inactive.png') });
  for (const target of await pane.locator('[data-crew-brick] button:visible').all()) {
    const box = await target.boundingBox();
    expect(Math.round(box!.width)).toBeGreaterThanOrEqual(44);
    expect(Math.round(box!.height)).toBeGreaterThanOrEqual(44);
  }
});


test('long helper titles wrap without pushing status or controls off the row at larger text sizes', async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 1000 });
  await page.goto('/e2e/fixtures/tasks-grid.html?stress');
  const pane = page.locator('#fixture-pane');
  await pane.getByRole('tab', { name: /^Helpers/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Show inactive helpers (3)' }).click();
  await expect(pane.locator('[data-crew-brick]')).toHaveCount(12);
  for (const largerText of [false, true]) {
    if (largerText) await page.addStyleTag({ content: `
      [data-tray-preview] { font-size: 18.75px; line-height: 30px; }
      [data-tray-meta] { font-size: 15.75px; line-height: 24px; }
    ` });
    for (const width of [300, 390, 420, 720, 960]) {
      await pane.evaluate((node, width) => { node.style.width = width + 'px'; }, width);
      const violations = await pane.locator('[data-crew-brick]').evaluateAll((bricks) => bricks.flatMap((brick) => {
        const cell = brick.getBoundingClientRect();
        return [...brick.querySelectorAll<HTMLElement>('button, [data-tray-preview], [data-tray-meta]')].flatMap((element) => {
          const box = element.getBoundingClientRect();
          const label = (element.tagName + ': ' + element.textContent).slice(0, 100);
          // Title clamping is intentional vertically, but nothing may spill horizontally.
          const errors = [];
          if (box.left < cell.left - 1 || box.right > cell.right + 1) errors.push(label + ' crosses cell bounds');
          if (element.scrollWidth > element.clientWidth + 1) errors.push(label + ' clips horizontal content');
          return errors;
        });
      }));
      expect(violations, String({ width, largerText })).toEqual([]);
    }
  }
});
