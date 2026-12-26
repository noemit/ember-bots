import { expect, test, type Page } from '@playwright/test';

const openUpdater = async (page: Page, phase: string, label: string) => {
  await page.goto(`/?noDock&updater=${phase}`);
  if (phase === 'unsupported' || phase === 'disabled') {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('tab', { name: 'Computers', exact: true }).click();
    await page.getByRole('button', { name: 'Update details', exact: true }).click();
  } else await page.getByRole('button', { name: label, exact: true }).click();
  return page.getByRole('dialog', { name: 'Ember updates', exact: true });
};

// Exercise the real mock bridge and renderer; no release servers or installers are contacted.
test('available update waits for an explicit download, then confirms the bundled Kiln restart', async ({ page }, testInfo) => {
  const dialog = await openUpdater(page, 'available', 'Update available');
  await expect(dialog).toContainText(/Ember.*available/);
  await expect(dialog.getByRole('button', { name: 'Download update', exact: true })).toBeEnabled();
  await expect(page.getByRole('progressbar')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('update-available.png') });

  await dialog.getByRole('button', { name: 'Download update', exact: true }).click();
  await expect(dialog.getByRole('progressbar', { name: 'Ember update download' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Restart and install', exact: true })).toBeVisible();
  await expect(dialog).toContainText(/only when you choose.*not when you quit/);
  await dialog.getByRole('button', { name: 'Restart and install', exact: true }).click();
  const confirmation = page.getByRole('dialog', { name: 'Restart Ember and install?', exact: true });
  await expect(confirmation).toContainText(/bundled Kiln.*running chats and tasks/);
  await expect(confirmation).toContainText(/Standalone Kilns.*keep running/);
  await expect(confirmation).toContainText(/not send an abort/);
  await page.screenshot({ path: testInfo.outputPath('update-restart-confirmation.png') });
  await confirmation.getByRole('button', { name: 'Keep working', exact: true }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Restart and install', exact: true })).toBeEnabled();
});

test('download progress is persistent and has an accessible numeric value', async ({ page }) => {
  const dialog = await openUpdater(page, 'downloading', 'Downloading update · 42%');
  await expect(dialog.getByRole('progressbar', { name: 'Ember update download' })).toHaveAttribute('aria-valuenow', '42');
  await expect(dialog.getByRole('button', { name: 'Downloading…', exact: true })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Downloading update · 42%', exact: true })).toBeVisible();
});

test('initial error with a known version retries download before offering restart', async ({ page }) => {
  const dialog = await openUpdater(page, 'error', 'Update needs attention');
  await expect(dialog).toContainText(/Ember.*Retry.*Releases/);
  await expect(dialog.getByRole('button', { name: 'Open Releases', exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Restart and install', exact: true })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(dialog.getByRole('progressbar')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Restart and install', exact: true })).toBeVisible();
});

for (const failure of ['returned', 'rejected'] as const) {
  test(`a ${failure} restart failure retries download, never another restart`, async ({ page }) => {
    const dialog = await openUpdater(page, 'downloaded', 'Update ready');
    await page.evaluate((failure) => {
      const original = window.ember.updateAction!;
      sessionStorage.setItem('update-actions', '[]');
      window.ember.updateAction = async (action) => {
        const actions = JSON.parse(sessionStorage.getItem('update-actions')!);
        sessionStorage.setItem('update-actions', JSON.stringify([...actions, action]));
        if (action === 'restart') {
          if (failure === 'rejected') throw new Error('Fixture restart failure');
          return { ...(await window.ember.getUpdateState!()), phase: 'error' };
        }
        return original(action);
      };
    }, failure);
    await dialog.getByRole('button', { name: 'Restart and install', exact: true }).click();
    await page.getByRole('dialog', { name: 'Restart Ember and install?', exact: true }).getByRole('button', { name: 'Restart and install', exact: true }).click();
    await expect(dialog.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Restart and install', exact: true })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(dialog.getByRole('progressbar')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Restart and install', exact: true })).toBeVisible();
    expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('update-actions')!))).toEqual(['restart', 'download']);
    await expect(page.getByRole('dialog', { name: 'Restart Ember and install?', exact: true })).toHaveCount(0);
  });
}

test('error without a known version retries checking rather than downloading', async ({ page }) => {
  await page.addInitScript(() => {
    let bridge: typeof window.ember;
    Object.defineProperty(window, 'ember', { configurable: true, get: () => bridge, set: (value: typeof window.ember) => {
      bridge = { ...value, getUpdateState: async () => ({ phase: 'error', currentVersion: '1.22.0', supported: true }) };
    } });
  });
  await page.goto('/?noDock&updater=error');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('tab', { name: 'Computers', exact: true }).click();
  await page.getByRole('button', { name: 'Update details', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Ember updates', exact: true });
  await dialog.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Download update', exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Restart and install', exact: true })).toHaveCount(0);
});

for (const phase of ['unsupported', 'disabled']) {
  test(`${phase} desktop offers manual releases without installation controls`, async ({ page }) => {
    const dialog = await openUpdater(page, phase, 'Check for updates');
    await expect(dialog).toContainText(phase === 'unsupported' ? /Ember.*platform.*manually/ : /development.*Canary/);
    await expect(dialog.getByRole('button', { name: 'Open Releases', exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: /Check for updates|Download update|Restart and install|Retry/ })).toHaveCount(0);
  });
}

for (const remote of [false, true]) {
  test(`${remote ? 'remote bridge without capability' : 'normal browser fixture'} never discovers desktop updates`, async ({ page }) => {
    const requests: string[] = [];
    const errors: string[] = [];
    page.on('request', request => { if (/api\.github\.com/.test(request.url())) requests.push(request.url()); });
    page.on('pageerror', error => errors.push(error.message));
    if (remote) {
      await page.addInitScript(() => {
        let bridge: typeof window.ember;
        Object.defineProperty(window, 'ember', { configurable: true, get: () => bridge, set: (value: typeof window.ember) => {
          const forbidden = (): never => {
            sessionStorage.setItem('unexpected-updater-call', 'true');
            throw new Error('Remote bridge must not invoke desktop updates');
          };
          bridge = { ...value, capabilities: { ...value.capabilities!, desktopUpdates: false }, getUpdateState: forbidden, onUpdateState: forbidden, updateAction: forbidden };
        } });
      });
    }
    await page.goto(remote ? '/?noDock&updater=available' : '/?noDock');
    await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /Check for updates|Update available|Update ready|Downloading update|Update needs attention/ })).toHaveCount(0);
    await openUpdateSettings(page);
    await expect(page.getByRole('button', { name: 'Daily update checks' })).toHaveCount(0);
    expect(await page.evaluate(() => sessionStorage.getItem('unexpected-updater-call'))).toBeNull();
    expect(requests).toEqual([]);
    expect(errors).toEqual([]);
  });
}

const storedConsent = (page: Page) => page.evaluate(async () => (await window.ember.getSettings()).updateCheckConsent);
const openUpdateSettings = async (page: Page) => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('tab', { name: 'Computers', exact: true }).click();
};

test('existing users can opt in and revoke in Settings; Check now does not grant consent', async ({ page }, info) => {
  await page.goto('/?noDock&updater=idle');
  await openUpdateSettings(page); // No forced onboarding for an already configured install.
  const toggle = page.getByRole('button', { name: 'Daily update checks', exact: true });
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  expect(await storedConsent(page)).toBeUndefined();
  await page.getByRole('button', { name: 'Check now', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Update available', exact: true }).last()).toBeVisible();
  expect(await storedConsent(page)).toBeUndefined();
  await toggle.click();
  await expect.poll(() => storedConsent(page)).toBe('allowed');
  await page.reload();
  await openUpdateSettings(page);
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await toggle.click();
  await expect.poll(() => storedConsent(page)).toBe('declined');
  await page.reload();
  await openUpdateSettings(page);
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByText('Automatic checks are off. You can check manually below.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Check now', exact: true })).toBeEnabled();
  await page.screenshot({ path: info.outputPath('daily-update-preference.png') });
});

async function reachUpdateChoice(page: Page, firstVisit: boolean) {
  const wizard = page.getByTestId('onboarding');
  await wizard.getByRole('button', { name: /Choose an AI/ }).click();
  if (firstVisit) {
    const model = wizard.getByLabel('Default model for');
    await expect.poll(() => model.locator('option').count()).toBeGreaterThan(1);
    await model.selectOption({ index: 1 });
  }
  await wizard.getByRole('button', { name: /Pick a workspace/ }).click();
  await wizard.getByRole('button', { name: 'Use workspace' }).click();
  await expect(wizard.getByRole('radio', { name: 'Check automatically' })).toBeVisible();
}

test('onboarding shows neither choice by default and remembers both explicit choices on revisit', async ({ page }, info) => {
  await page.goto('/?fixture=onboarding&noDock&updater=idle');
  const wizard = page.getByTestId('onboarding');
  const off = wizard.getByRole('radio', { name: 'Keep checks off' });
  const on = wizard.getByRole('radio', { name: 'Check automatically' });
  await reachUpdateChoice(page, true);
  await expect(off).not.toBeChecked();
  await expect(on).not.toBeChecked();
  await page.screenshot({ path: info.outputPath('onboarding-update-choice.png') });
  await wizard.getByTestId('onboarding-next').click();
  await expect(wizard.getByRole('heading', { name: 'Free, open source, and private.' })).toBeVisible();
  expect(await storedConsent(page)).toBeUndefined();
  await wizard.getByRole('button', { name: 'Back' }).click();
  await off.check();
  await expect.poll(() => storedConsent(page)).toBe('declined');
  await page.reload();
  await reachUpdateChoice(page, false);
  await expect(off).toBeChecked();
  await expect(on).not.toBeChecked();
  await on.check();
  await expect.poll(() => storedConsent(page)).toBe('allowed');
  await page.reload();
  await reachUpdateChoice(page, false);
  await expect(on).toBeChecked();
  await expect(off).not.toBeChecked();
});

for (const dismiss of ['Skip for now', 'Escape'] as const) {
  test(`${dismiss} leaves consent absent and does not force the update step on the next launch`, async ({ page }) => {
    await page.goto('/?fixture=onboarding&noDock&updater=idle');
    const wizard = page.getByTestId('onboarding');
    await reachUpdateChoice(page, true);
    await expect(wizard.getByRole('radio', { name: 'Check automatically' })).not.toBeChecked();
    if (dismiss === 'Escape') await page.keyboard.press('Escape');
    else await wizard.getByRole('button', { name: dismiss }).click();
    await expect(wizard).toHaveCount(0);
    await expect.poll(() => page.evaluate(async () => (await window.ember.getSettings()).onboardingDismissedAt)).toBeGreaterThan(0);
    await page.reload();
    await openUpdateSettings(page);
    await expect(page.getByRole('button', { name: 'Daily update checks' })).toHaveAttribute('aria-pressed', 'false');
    expect(await storedConsent(page)).toBeUndefined();
  });
}

for (const updater of ['', 'disabled', 'unsupported']) {
  test(`${updater || 'browser'} installation has no update permission controls`, async ({ page }) => {
    // The firstrun fixture needs no model choice to dismiss this recovery guide.
    await page.goto(`/?fixture=firstrun&noDock&updater=${updater}`);
    const wizard = page.getByTestId('onboarding');
    await expect(wizard).toBeVisible();
    await expect(wizard.getByRole('button', { name: /Update checks/ })).toHaveCount(0);
    await wizard.getByRole('button', { name: 'Skip for now' }).click();
    await openUpdateSettings(page);
    if (updater) await expect(page.getByText('Installed: Ember 1.22.0')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Daily update checks' })).toHaveCount(0);
    expect(await storedConsent(page)).toBeUndefined();
  });
}

for (const phase of ['idle', 'checking', 'quiet-error', 'current']) {
  test(`${phase} update checks stay out of the top bar and remain reachable in Settings`, async ({ page }, info) => {
    await page.goto('/?noDock&updater=' + phase);
    await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /Check for updates|Update needs attention|Update available|Checking/ })).toHaveCount(0);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('tab', { name: 'Computers', exact: true }).click();
    await expect(page.getByText('Installed: Ember 1.22.0')).toBeVisible();
    if (phase === 'quiet-error') await expect(page.getByText(/Ember could not check GitHub/)).toBeVisible();
    if (phase === 'current') await expect(page.getByText(/up to date with the stable GitHub release/)).toBeVisible();
    await expect(page.getByRole('button', { name: phase === 'checking' ? 'Checking…' : 'Check now', exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath('updates-settings.png') });
  });
}
