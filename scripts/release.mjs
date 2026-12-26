#!/usr/bin/env node
/**
 * Reusable end-to-end Ember release orchestrator.
 *
 * Automates everything except the signed/notarized macOS build:
 *   1. Preflight checks, version bump, changelog check, test gate (`bun run check`), commit & tag push.
 *   2. Prints a copy-pasteable macOS build + sign + verify + upload script (before Linux packaging, per RELEASES.md).
 *   3. Creates the GitHub draft release `v<version>` ("Ember <version>").
 *   4. Builds, checksums, and uploads Linux x64 assets (`AppImage`, `tar.gz`, `latest-linux.yml`, `tinder-linux-x64`).
 *   5. Builds, signs, verifies, and uploads Android APK (`Ember-android.apk`, `SHA256SUMS-android.txt`) for >= 1.28.0.
 *   6. Watches the GitHub Actions Windows workflow for `v<version>`, downloads the artifact, verifies checksums, and uploads it.
 *   7. Waits for explicit owner confirmation that the signed/notarized macOS build is verified & uploaded.
 *   8. Runs `scripts/release-assets.mjs` full draft download audit and promotes the release to Latest.
 *
 * Usage:
 *   bun run release -- 1.30.0 [--windows manual|signed] [--resume] [--skip-checks] [--skip-android] [--dry-run] [--print-mac]
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { pathToFileURL } from 'node:url';
import { requiresAndroid } from './android-apk.mjs';
import { checksums, platformFiles, promote, required, validateVersion } from './release-assets.mjs';

export const REPO = 'noemit/ember-bots';

export function parseReleaseArgs(argv) {
  const opts = {
    version: '',
    windows: 'manual',
    resume: false,
    skipChecks: false,
    skipAndroid: false,
    dryRun: false,
    printMac: false,
    help: false,
  };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--resume') opts.resume = true;
    else if (arg === '--skip-checks') opts.skipChecks = true;
    else if (arg === '--skip-android') opts.skipAndroid = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--print-mac') opts.printMac = true;
    else if (arg === '--windows') {
      opts.windows = argv[++i] ?? '';
    } else if (arg.startsWith('--windows=')) {
      opts.windows = arg.slice('--windows='.length);
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown flag: ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  if (!opts.help) {
    opts.version = (positional[0] ?? '').replace(/^v/, '');
    validateVersion(opts.version);
    if (!['manual', 'signed'].includes(opts.windows)) {
      throw new Error(`--windows must be "manual" or "signed" (got "${opts.windows}").`);
    }
  }
  return opts;
}

export function extractChangelogSection(changelogText, version) {
  const escaped = version.replaceAll('.', '\\.');
  const re = new RegExp(`^## \\[${escaped}\\][^\\n]*\\n([\\s\\S]*?)(?=^## \\[|\\Z)`, 'm');
  const match = changelogText.match(re);
  return match ? match[1].trim() : '';
}

export function buildMacReleaseScript(version, windows = 'manual', repo = REPO) {
  validateVersion(version);
  const tag = `v${version}`;
  return [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    '',
    `# Ember ${version} — Signed & Notarized macOS Apple Silicon Release Script`,
    '# Prerequisites on your Mac:',
    '#   1. Developer ID Application certificate installed in Keychain',
    '#   2. Notarization env vars exported: APPLE_ID, APPLE_PASSWORD, APPLE_TEAM_ID',
    '#      (or APPLE_KEYCHAIN_PROFILE if configured in build/notarize.js)',
    '#   3. Authenticated GitHub CLI (`gh auth status`)',
    '',
    `VERSION="${version}"`,
    `TAG="${tag}"`,
    `REPO="${repo}"`,
    `WINDOWS_MODE="${windows}"`,
    '',
    'git fetch origin --tags',
    'git checkout "$TAG"',
    '',
    'bun install --frozen-lockfile',
    'bun install --frozen-lockfile --cwd packages/kiln',
    'rm -rf release',
    '',
    '# Build signed + notarized DMG & ZIP with emberUpdateChannel=stable, plus standalone Tinder',
    'bun run dist:mac',
    'bun run dist:cli',
    '',
    '# Native verification on BOTH DMG app and ZIP app (per docs/updating.md)',
    'VERIFY_DIR="$(mktemp -d)"',
    'MOUNT_DIR="$VERIFY_DIR/mnt"',
    'ZIP_DIR="$VERIFY_DIR/zip"',
    'mkdir -p "$MOUNT_DIR" "$ZIP_DIR"',
    'cleanup() {',
    '  hdiutil detach "$MOUNT_DIR" -quiet 2>/dev/null || true',
    '  rm -rf "$VERIFY_DIR"',
    '}',
    'trap cleanup EXIT',
    '',
    'echo "==> Verifying DMG app..."',
    'hdiutil attach "release/Ember-macos-arm64.dmg" -nobrowse -readonly -mountpoint "$MOUNT_DIR" -quiet',
    'codesign --verify --deep --strict "$MOUNT_DIR/Ember.app"',
    'spctl -a -vvv -t exec "$MOUNT_DIR/Ember.app"',
    'xcrun stapler validate "$MOUNT_DIR/Ember.app"',
    'file "$MOUNT_DIR/Ember.app/Contents/Resources/kiln" | grep -q "arm64"',
    'hdiutil detach "$MOUNT_DIR" -quiet',
    '',
    'echo "==> Verifying ZIP app..."',
    'ditto -x -k "release/Ember-macos-arm64.zip" "$ZIP_DIR"',
    'codesign --verify --deep --strict "$ZIP_DIR/Ember.app"',
    'spctl -a -vvv -t exec "$ZIP_DIR/Ember.app"',
    'xcrun stapler validate "$ZIP_DIR/Ember.app"',
    'file "$ZIP_DIR/Ember.app/Contents/Resources/kiln" | grep -q "arm64"',
    '',
    '# Stage ONLY exact macOS contract files and generate SHA256SUMS-macos.txt',
    'STAGE_DIR="$VERIFY_DIR/macos-stage"',
    'mkdir -p "$STAGE_DIR"',
    'cp release/Ember-macos-arm64.dmg \\',
    '   release/Ember-macos-arm64.dmg.blockmap \\',
    '   release/Ember-macos-arm64.zip \\',
    '   release/Ember-macos-arm64.zip.blockmap \\',
    '   release/tinder-macos-arm64 \\',
    '   release/latest-mac.yml \\',
    '   "$STAGE_DIR/"',
    'node scripts/release-assets.mjs checksums "$STAGE_DIR" macos "$VERSION" "$WINDOWS_MODE"',
    '',
    'echo "==> Uploading signed macOS assets to draft release $TAG..."',
    'gh release upload "$TAG" --repo "$REPO" \\',
    '  "$STAGE_DIR/Ember-macos-arm64.dmg" \\',
    '  "$STAGE_DIR/Ember-macos-arm64.dmg.blockmap" \\',
    '  "$STAGE_DIR/Ember-macos-arm64.zip" \\',
    '  "$STAGE_DIR/Ember-macos-arm64.zip.blockmap" \\',
    '  "$STAGE_DIR/tinder-macos-arm64" \\',
    '  "$STAGE_DIR/latest-mac.yml" \\',
    '  "$STAGE_DIR/SHA256SUMS-macos.txt"',
    '',
    'echo "Done! Signed macOS assets for $TAG are verified and uploaded."',
    '',
  ].join('\n');
}

export function expectedMacAssetNames() {
  return [
    ...required.macos,
    'Ember-macos-arm64.dmg.blockmap',
    'Ember-macos-arm64.zip.blockmap',
    'latest-mac.yml',
    'SHA256SUMS-macos.txt',
  ];
}

function run(cmd, args, opts = {}) {
  const { dryRun = false, capture = false, cwd = process.cwd(), env = process.env } = opts;
  const display = `${cmd} ${args.join(' ')}`;
  if (dryRun) {
    console.log(`[dry-run] ${display}`);
    return '';
  }
  console.log(`$ ${display}`);
  if (capture) {
    return execFileSync(cmd, args, { cwd, env, encoding: 'utf8' });
  }
  execFileSync(cmd, args, { cwd, env, stdio: 'inherit' });
  return '';
}

function findDraftRelease(tag) {
  const raw = execFileSync('gh', ['api', `repos/${REPO}/releases`, '--paginate', '--slurp'], { encoding: 'utf8' });
  const pages = JSON.parse(raw);
  const all = pages.flat();
  const match = all.find((r) => r?.tag_name === tag);
  return match ?? null;
}

function uploadedAssetNames(tag) {
  const release = findDraftRelease(tag);
  if (!release) return new Set();
  return new Set((release.assets ?? []).map((a) => a.name));
}

function uploadMissingAssets(tag, dir, filenames, dryRun) {
  const existing = dryRun ? new Set() : uploadedAssetNames(tag);
  const toUpload = filenames.filter((name) => !existing.has(name));
  if (toUpload.length === 0) {
    console.log(`All ${filenames.length} assets from ${dir} are already uploaded to ${tag}.`);
    return;
  }
  run('gh', ['release', 'upload', tag, '--repo', REPO, ...toUpload.map((name) => join(dir, name))], { dryRun });
}

async function waitForWindowsWorkflow(tag, dryRun) {
  if (dryRun) {
    console.log(`[dry-run] Watch GitHub Actions windows.yml for tag ${tag}, download ember-windows-x64, verify checksums, and upload.`);
    return;
  }
  console.log(`\n==> Waiting for GitHub Actions Windows workflow for ${tag}...`);
  let runId = null;
  for (let attempt = 0; attempt < 24; attempt += 1) {
    const json = execFileSync(
      'gh',
      ['run', 'list', '--repo', REPO, '--workflow', 'windows.yml', '--limit', '15', '--json', 'databaseId,headBranch,status,conclusion'],
      { encoding: 'utf8' },
    );
    const runs = JSON.parse(json);
    const match = runs.find((r) => r.headBranch === tag);
    if (match) {
      runId = String(match.databaseId);
      break;
    }
    if (attempt === 0) {
      console.log(`Waiting for windows.yml run triggered by tag ${tag}...`);
    }
    await new Promise((r) => setTimeout(r, 5_000));
  }
  if (!runId) {
    throw new Error(`Could not find a GitHub Actions windows.yml run for tag ${tag}. Trigger it manually or re-run with --resume.`);
  }
  run('gh', ['run', 'watch', runId, '--repo', REPO, '--exit-status']);
  return runId;
}

function printHelp() {
  console.log(`Usage: bun run release -- <version> [options]

Options:
  --windows manual|signed   Windows distribution policy (default: manual)
  --resume                  Resume an in-progress draft release (skip already-done steps)
  --skip-checks             Skip running \`bun run check\` before tagging
  --skip-android            Skip local Android APK build (only if uploading separately)
  --print-mac               Print only the macOS build/sign/verify/upload script and exit
  --dry-run                 Print commands and Mac script without mutating git/GitHub or building
  -h, --help                Show this help
`);
}

async function main() {
  const opts = parseReleaseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const { version, windows, resume, skipChecks, skipAndroid, dryRun, printMac } = opts;
  const tag = `v${version}`;
  const macScript = buildMacReleaseScript(version, windows);

  if (printMac) {
    process.stdout.write(macScript);
    return;
  }

  // 1. Preflight & version preparation
  const pkgPath = resolve('package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const currentBranch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).trim();
  if (currentBranch !== 'main' && !dryRun) {
    throw new Error(`Switch to main before releasing (currently on "${currentBranch}").`);
  }
  if (!dryRun) {
    run('gh', ['auth', 'status']);
  }

  const tagExistsLocal = Boolean(execFileSync('git', ['tag', '-l', tag], { encoding: 'utf8' }).trim());
  if (!resume) {
    const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim();
    if (dirty && !dryRun) {
      throw new Error('Working tree has uncommitted changes. Commit or stash them before starting a release.');
    }
    if (tagExistsLocal) {
      throw new Error(`Tag ${tag} already exists locally. Use --resume to continue an existing draft or pick a newer version.`);
    }
    if (pkg.version !== version) {
      console.log(`\n==> Bumping package.json version ${pkg.version} -> ${version}`);
      if (!dryRun) {
        pkg.version = version;
        writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
      }
    }
    if (!skipChecks) {
      console.log('\n==> Running bun run check...');
      run('bun', ['run', 'check'], { dryRun });
    }
    const afterBumpDirty = dryRun ? true : Boolean(execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim());
    if (afterBumpDirty) {
      run('git', ['add', 'package.json'], { dryRun });
      run('git', ['commit', '-m', `Prepare Ember ${version}`], { dryRun });
    }
    run('git', ['tag', tag], { dryRun });
    run('git', ['push', 'origin', 'main'], { dryRun });
    run('git', ['push', 'origin', tag], { dryRun });
  } else if (pkg.version !== version) {
    throw new Error(`package.json is at ${pkg.version}, expected ${version} for --resume.`);
  }

  // 2. Print the Mac build/sign/verify/upload script BEFORE Linux packaging (per RELEASES.md)
  const macScriptPath = join(tmpdir(), `ember-release-mac-${tag}.sh`);
  if (!dryRun) {
    writeFileSync(macScriptPath, macScript, { mode: 0o755 });
  }
  console.log('\n========================================================================');
  console.log(`STEP FOR YOUR MAC (saved to ${macScriptPath})`);
  console.log('Run this on your Apple Silicon Mac while Linux, Android, and Windows run:');
  console.log('========================================================================\n');
  console.log(macScript);
  console.log('========================================================================\n');

  // 3. Create GitHub draft release (idempotent on --resume)
  const existingDraft = dryRun ? null : findDraftRelease(tag);
  if (existingDraft && !existingDraft.draft) {
    throw new Error(`Release ${tag} is already published and immutable. Bump to the next patch version instead.`);
  }
  if (!existingDraft) {
    const changelog = existsSync('CHANGELOG.md') ? readFileSync('CHANGELOG.md', 'utf8') : '';
    const notes = extractChangelogSection(changelog, version) || `Ember ${version}`;
    const notesFile = join(tmpdir(), `ember-release-notes-${tag}.md`);
    if (!dryRun) writeFileSync(notesFile, `${notes}\n`);
    try {
      run(
        'gh',
        ['release', 'create', tag, '--repo', REPO, '--draft', '--title', `Ember ${version}`, '--latest=false', '--notes-file', notesFile],
        { dryRun },
      );
    } finally {
      if (!dryRun) rmSync(notesFile, { force: true });
    }
  } else {
    console.log(`Using existing draft release ${tag} (id=${existingDraft.id}).`);
  }

  // 4. Automated Linux x64 build + checksums + upload
  const linuxExpected = [...required.linux, 'latest-linux.yml', 'SHA256SUMS-linux.txt'];
  const alreadyUploaded = dryRun ? new Set() : uploadedAssetNames(tag);
  const linuxMissing = linuxExpected.filter((name) => !alreadyUploaded.has(name));
  if (linuxMissing.length > 0) {
    console.log('\n==> Building Linux x64 release packages and Tinder CLI...');
    if (!dryRun) rmSync('release', { recursive: true, force: true });
    run('bun', ['run', 'dist:linux'], { dryRun });
    run('bun', ['run', 'dist:cli'], { dryRun });
    const linuxStage = dryRun ? '/tmp/linux-stage' : mkdtempSync(join(tmpdir(), `ember-linux-${tag}-`));
    try {
      if (!dryRun) {
        for (const file of [...required.linux, 'latest-linux.yml']) {
          copyFileSync(join('release', file), join(linuxStage, file));
        }
        checksums(linuxStage, 'linux', version, windows);
      } else {
        console.log(`[dry-run] Stage Linux contract files and run checksums(..., "linux", "${version}", "${windows}")`);
      }
      uploadMissingAssets(tag, linuxStage, linuxExpected, dryRun);
    } finally {
      if (!dryRun) rmSync(linuxStage, { recursive: true, force: true });
    }
  } else {
    console.log('Linux x64 assets already uploaded.');
  }

  // 5. Automated Android APK build + sign + verify + upload (>= 1.28.0)
  if (requiresAndroid(version) && !skipAndroid) {
    const androidExpected = [...required.android, 'SHA256SUMS-android.txt'];
    const currentAssets = dryRun ? new Set() : uploadedAssetNames(tag);
    const androidMissing = androidExpected.filter((name) => !currentAssets.has(name));
    if (androidMissing.length > 0) {
      const missingEnv = ['KEYSTORE', 'KEY_ALIAS', 'STORE_PASSWORD', 'KEY_PASSWORD', 'CERT_SHA256']
        .map((k) => `EMBER_ANDROID_${k}`)
        .filter((k) => !process.env[k]);
      if (missingEnv.length > 0 && !dryRun) {
        console.log(`\nAndroid signing env vars not set (${missingEnv.join(', ')}).`);
        console.log('Set them and run `bun run dist:android`, then upload release/android/Ember-android.apk and SHA256SUMS-android.txt to the draft before confirming promotion.');
      } else {
        console.log('\n==> Building and signing Android APK...');
        run('bun', ['run', 'dist:android'], { dryRun });
        uploadMissingAssets(tag, resolve('release/android'), androidExpected, dryRun);
      }
    } else {
      console.log('Android APK assets already uploaded.');
    }
  }

  // 6. Automated Windows x64 CI watch + download + verify + upload
  const winExpected = [
    ...required.windows,
    'Ember-windows-x64-setup.exe.blockmap',
    ...(windows === 'signed' ? ['latest.yml'] : []),
    'SHA256SUMS-windows.txt',
  ];
  const afterAndroidAssets = dryRun ? new Set() : uploadedAssetNames(tag);
  const winMissing = winExpected.filter((name) => !afterAndroidAssets.has(name));
  if (winMissing.length > 0) {
    const runId = await waitForWindowsWorkflow(tag, dryRun);
    const winDir = dryRun ? '/tmp/win-stage' : mkdtempSync(join(tmpdir(), `ember-win-${tag}-`));
    try {
      if (!dryRun) {
        run('gh', ['run', 'download', runId, '--repo', REPO, '--name', 'ember-windows-x64', '--dir', winDir]);
        checksums(winDir, 'windows', version, windows, true);
        const files = [...platformFiles(winDir, 'windows', windows), 'SHA256SUMS-windows.txt'];
        uploadMissingAssets(tag, winDir, files, false);
      } else {
        console.log(`[dry-run] Verify SHA256SUMS-windows.txt and upload Windows assets to ${tag}`);
      }
    } finally {
      if (!dryRun) rmSync(winDir, { recursive: true, force: true });
    }
  } else {
    console.log('Windows x64 assets already uploaded.');
  }

  if (dryRun) {
    console.log(`\n[dry-run] Would wait for owner confirmation ("signed"), then run promote("${version}", "${windows}").`);
    return;
  }

  // 7. Interactive confirmation gate for signed & notarized macOS build
  const rl = createInterface({ input, output });
  try {
    const macNeeded = expectedMacAssetNames();
    for (;;) {
      const present = uploadedAssetNames(tag);
      const missingMac = macNeeded.filter((name) => !present.has(name));
      console.log('\n------------------------------------------------------------------------');
      if (missingMac.length > 0) {
        console.log(`Waiting on macOS assets in draft ${tag}: ${missingMac.join(', ')}`);
      } else {
        console.log(`All ${macNeeded.length} macOS assets are present in draft ${tag}.`);
      }
      console.log(`(Mac script is saved at ${macScriptPath})`);
      const answer = (
        await rl.question(
          'Confirm macOS build is signed, notarized, verified & uploaded — type "signed" to audit & promote (or "quit" to resume later): ',
        )
      )
        .trim()
        .toLowerCase();
      if (answer === 'quit' || answer === 'q') {
        console.log(`Paused before promotion. Re-run later with: bun run release -- ${version} --windows ${windows} --resume`);
        return;
      }
      if (answer !== 'signed') {
        console.log('Please type "signed" once the signed macOS build is uploaded, or "quit" to pause.');
        continue;
      }
      const recheck = uploadedAssetNames(tag);
      const stillMissing = macNeeded.filter((name) => !recheck.has(name));
      if (stillMissing.length > 0) {
        console.log(`Draft ${tag} is still missing macOS assets: ${stillMissing.join(', ')}. Finish the Mac upload and try again.`);
        continue;
      }
      break;
    }
  } finally {
    rl.close();
  }

  // 8. Final full-draft download audit and promotion to Latest
  console.log(`\n==> Auditing full draft ${tag} and promoting to Latest...`);
  promote(version, windows);
  console.log(`\nPublished Ember ${version}: https://github.com/${REPO}/releases/tag/${tag}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(`\nRelease failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
