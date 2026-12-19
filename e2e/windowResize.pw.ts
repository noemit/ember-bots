import { expect, test, type Page } from '@playwright/test';

const RESIZE_MATRIX = [
  { width: 1440, height: 900 },
  { width: 1180, height: 760 },
  { width: 960, height: 680 },
  { width: 850, height: 620 },
  { width: 850, height: 480 },
  { width: 768, height: 540 },
  { width: 720, height: 480 },
  { width: 640, height: 520 },
  { width: 500, height: 600 },
  { width: 1280, height: 800 },
] as const;

const assertFitsViewport = async (page: Page, label: string, options?: { minMainWidth?: number }) => {
  await expect.poll(async () => {
    const m = await page.evaluate(() => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const root = document.getElementById('root')?.getBoundingClientRect();
      const body = document.body.getBoundingClientRect();
      const surface = document.querySelector('[data-composer-surface]')?.getBoundingClientRect();
      const main = document.querySelector('main')?.getBoundingClientRect();
      const sendBtn = document.querySelector(
        'button[aria-label*="Send"], button[aria-label="Stop generating"]'
      )?.getBoundingClientRect();
      const cancelNew = document.querySelector('button[aria-label="Cancel new bot"]')?.getBoundingClientRect();
      return {
        vw,
        vh,
        scrollW: document.documentElement.scrollWidth,
        scrollH: document.documentElement.scrollHeight,
        bodyW: body.width,
        bodyH: body.height,
        rootW: root?.width ?? 0,
        rootH: root?.height ?? 0,
        surfaceRight: surface?.right ?? 0,
        surfaceBottom: surface?.bottom ?? 0,
        sendRight: sendBtn?.right ?? 0,
        sendBottom: sendBtn?.bottom ?? 0,
        cancelRight: cancelNew?.right ?? 0,
        mainW: main?.width ?? 0,
      };
    });
    const issues: string[] = [];
    if (Math.abs(m.bodyW - m.vw) > 2 || Math.abs(m.bodyH - m.vh) > 2) {
      issues.push(`body=${m.bodyW}x${m.bodyH} != vp=${m.vw}x${m.vh}`);
    }
    if (Math.abs(m.rootW - m.vw) > 2 || Math.abs(m.rootH - m.vh) > 2) {
      issues.push(`root=${m.rootW}x${m.rootH} != vp=${m.vw}x${m.vh}`);
    }
    if (m.scrollW > m.vw + 1) issues.push(`scrollW=${m.scrollW} > vw=${m.vw}`);
    if (m.scrollH > m.vh + 1) issues.push(`scrollH=${m.scrollH} > vh=${m.vh}`);
    if (m.surfaceRight > m.vw + 1) issues.push(`composerRight=${m.surfaceRight} > vw=${m.vw}`);
    if (m.surfaceBottom > m.vh + 1) issues.push(`composerBottom=${m.surfaceBottom} > vh=${m.vh}`);
    if (m.sendRight > m.vw + 1 || m.sendBottom > m.vh + 1) {
      issues.push(`sendBtn=(${m.sendRight},${m.sendBottom}) > vp=(${m.vw},${m.vh})`);
    }
    if (m.cancelRight > m.vw + 1) issues.push(`cancelNewRight=${m.cancelRight} > vw=${m.vw}`);
    if (options?.minMainWidth && m.mainW < options.minMainWidth) {
      issues.push(`mainW=${m.mainW} < ${options.minMainWidth}`);
    }
    return issues;
  }, { message: `${label} layout mismatch` }).toEqual([]);
};

test('active chat and New bot composer stay flush inside the window across resizes down to <= 850px', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.locator('[data-composer-surface]')).toBeVisible();

  for (const size of RESIZE_MATRIX) {
    await page.setViewportSize(size);
    await assertFitsViewport(page, `chat ${size.width}x${size.height}`);
  }

  await page.setViewportSize({ width: 1200, height: 800 });
  await page.getByRole('button', { name: 'New bot', exact: true }).click();
  await page.locator('summary').filter({ hasText: 'Standing instructions:' }).click();
  await expect(page.getByRole('radio', { name: 'Ultra Delegator' })).toBeVisible();
  await page.getByRole('radio', { name: 'Ultra Delegator' }).click();

  for (const size of RESIZE_MATRIX) {
    await page.setViewportSize(size);
    await assertFitsViewport(page, `newbot ${size.width}x${size.height}`);
  }
});

test('all interface zoom presets track window resizes cleanly even if viewport CSS vars lag', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto('/');
  await expect(page.locator('[data-composer-surface]')).toBeVisible();

  for (const zoom of ['0.92', '1', '1.08']) {
    await page.evaluate((z) => {
      document.documentElement.style.setProperty('--interface-zoom', z);
      // Simulate stale --viewport-* vars from an earlier window size; pure CSS sizing must ignore them.
      document.documentElement.style.setProperty('--viewport-width', '1600px');
      document.documentElement.style.setProperty('--viewport-height', '1000px');
    }, zoom);
    for (const size of [
      { width: 850, height: 600 },
      { width: 850, height: 480 },
      { width: 1320, height: 860 },
      { width: 720, height: 480 },
    ]) {
      await page.setViewportSize(size);
      await assertFitsViewport(page, `zoom=${zoom} ${size.width}x${size.height}`);
    }
  }
});

test('wide rail mode preserves ChatView room at 850px and 768px', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto('/');
  await expect(page.locator('[data-composer-surface]')).toBeVisible();

  await page.getByRole('button', { name: 'Widen the session list' }).click();

  for (const size of [
    { width: 850, height: 600 },
    { width: 768, height: 540 },
  ]) {
    await page.setViewportSize(size);
    await assertFitsViewport(page, `wide-rail ${size.width}x${size.height}`, { minMainWidth: 340 });
  }
});
