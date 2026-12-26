import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const notarize = createRequire(import.meta.url)(`../${manifest.build.afterSign}`);

describe('desktop updater packaging boundaries', () => {
  test('only an explicit Mac release reaches the notarization hook, even with a profile set', async () => {
    expect(manifest.build.mac.notarize).toBe(false);
    const hook = notarize.default;
    const { EMBER_RELEASE, APPLE_KEYCHAIN_PROFILE } = process.env;
    // A nonexistent bundle keeps this test offline even if the release gate regresses.
    const context = { electronPlatformName: 'darwin', appOutDir: import.meta.filename };
    try {
      process.env.APPLE_KEYCHAIN_PROFILE = 'test-only';
      delete process.env.EMBER_RELEASE;
      await expect(hook(context)).resolves.toBeUndefined();
      process.env.EMBER_RELEASE = '0';
      await expect(hook(context)).resolves.toBeUndefined();
      process.env.EMBER_RELEASE = '1';
      await expect(hook(context)).rejects.toThrow(/no app bundle/);
    } finally {
      if (EMBER_RELEASE === undefined) delete process.env.EMBER_RELEASE;
      else process.env.EMBER_RELEASE = EMBER_RELEASE;
      if (APPLE_KEYCHAIN_PROFILE === undefined) delete process.env.APPLE_KEYCHAIN_PROFILE;
      else process.env.APPLE_KEYCHAIN_PROFILE = APPLE_KEYCHAIN_PROFILE;
    }
  });

  test('the release hook requires explicit acceptance before stapling', () => {
    for (const output of ['', 'not JSON', '{}', '{"status":"In Progress"}', '{"status":"Invalid"}']) {
      expect(() => notarize.acceptedSubmission(output)).toThrow(/notarytool/);
    }
    expect(() => notarize.acceptedSubmission('{"status":"Accepted"}')).not.toThrow();
  });

  test('only release distribution scripts opt packaged apps into stable updates', () => {
    for (const name of ['dist:mac', 'dist:win', 'dist:linux']) {
      expect(manifest.scripts[name]).toContain('--config.extraMetadata.emberUpdateChannel=stable');
      expect(manifest.scripts[name]).toContain('--publish never');
    }
    for (const name of ['dist', 'dist:mac:local']) {
      expect(manifest.scripts[name]).toContain('EMBER_RELEASE=0 electron-builder');
      expect(manifest.scripts[name]).not.toContain('emberUpdateChannel');
      expect(manifest.scripts[name]).toContain('--publish never');
    }
    // A shared marker would also enable unsigned CI and direct development packaging.
    expect(manifest.emberUpdateChannel).toBeUndefined();
    expect(manifest.build.extraMetadata?.emberUpdateChannel).toBeUndefined();
  });

  test('release packages retain signing gates and the reviewed stable GitHub destination', () => {
    for (const name of ['dist:mac', 'dist:win']) {
      expect(manifest.scripts[name]).toContain('--config.forceCodeSigning=true');
    }
    expect(manifest.scripts['dist:mac']).toContain('EMBER_RELEASE=1');
    expect(manifest.build.win.verifyUpdateCodeSignature).toBe(true);
    expect(manifest.build.publish).toEqual([
      { provider: 'github', owner: 'noemit', repo: 'ember-bots', channel: 'latest', releaseType: 'release' },
    ]);
    expect(manifest.build.mac.target).toEqual(['dmg', 'zip']);
    expect(manifest.build.win.target).toContain('nsis');
    expect(manifest.build.linux.target).toContain('AppImage');
  });
});
