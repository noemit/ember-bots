import { describe, expect, test } from 'bun:test';
import {
  buildMacReleaseScript,
  expectedMacAssetNames,
  extractChangelogSection,
  parseReleaseArgs,
} from '../scripts/release.mjs';

describe('release orchestrator script', () => {
  test('parses version (with or without v prefix) and release flags', () => {
    expect(parseReleaseArgs(['v1.30.0'])).toMatchObject({
      version: '1.30.0',
      windows: 'manual',
      resume: false,
      dryRun: false,
      printMac: false,
    });
    expect(parseReleaseArgs(['1.30.1', '--windows=signed', '--resume', '--skip-checks', '--dry-run'])).toMatchObject({
      version: '1.30.1',
      windows: 'signed',
      resume: true,
      skipChecks: true,
      dryRun: true,
    });
    expect(() => parseReleaseArgs(['1.30.0-beta.1'])).toThrow();
    expect(() => parseReleaseArgs(['1.30.0', '--windows', 'invalid'])).toThrow();
    expect(() => parseReleaseArgs(['1.30.0', '--bogus'])).toThrow();
  });

  test('extracts matching version notes from CHANGELOG.md', () => {
    const sample = [
      '# Changelog',
      '',
      '## [1.30.0] - 2026-12-26',
      '### Added',
      '- Settings Updates tab',
      '- Container creation',
      '',
      '## [1.29.0] - 2026-12-20',
      '- Older entry',
    ].join('\n');

    expect(extractChangelogSection(sample, '1.30.0')).toBe('### Added\n- Settings Updates tab\n- Container creation');
    expect(extractChangelogSection(sample, '1.31.0')).toBe('');
  });

  test('generates self-contained Mac build, signing verification, checksum, and upload script without --clobber', () => {
    const script = buildMacReleaseScript('1.30.0', 'manual');
    expect(script).toContain('git checkout "$TAG"');
    expect(script).toContain('bun run dist:mac');
    expect(script).toContain('bun run dist:cli');
    expect(script).toContain('codesign --verify --deep --strict "$MOUNT_DIR/Ember.app"');
    expect(script).toContain('spctl -a -vvv -t exec "$MOUNT_DIR/Ember.app"');
    expect(script).toContain('xcrun stapler validate "$MOUNT_DIR/Ember.app"');
    expect(script).toContain('codesign --verify --deep --strict "$ZIP_DIR/Ember.app"');
    expect(script).toContain('node scripts/release-assets.mjs checksums "$STAGE_DIR" macos "$VERSION" "$WINDOWS_MODE"');
    expect(script).toContain('gh release upload "$TAG" --repo "$REPO"');
    expect(script).not.toContain('--clobber');
    for (const asset of expectedMacAssetNames()) {
      expect(script).toContain(asset);
    }
  });
});
