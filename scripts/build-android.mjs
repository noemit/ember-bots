import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { androidName, apkSigner, releaseFingerprint, requiresAndroid, verifyApk } from './android-apk.mjs';
import { checksums, validateVersion } from './release-assets.mjs';

const mode = process.argv[2];
if (!['preview', 'release'].includes(mode)) throw new Error('Specify preview or release.');
const preview = mode === 'preview';
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
validateVersion(version, false);
const env = { ...process.env };
// Gradle never needs the key or passwords. Only apksigner reads them for the explicit release.
for (const key of Object.keys(env)) if (key.startsWith('EMBER_ANDROID_')) delete env[key];
if (!preview) {
  if (!requiresAndroid(version)) throw new Error('Prepare the first Android release version before signing.');
  releaseFingerprint();
  for (const key of ['KEYSTORE', 'KEY_ALIAS', 'STORE_PASSWORD', 'KEY_PASSWORD']) {
    if (!process.env[`EMBER_ANDROID_${key}`]) throw new Error(`Set EMBER_ANDROID_${key} for release signing.`);
  }
}

const tasks = ['test', 'lint', preview ? 'assembleDebug' : 'assembleRelease'];
const windows = process.platform === 'win32';
execFileSync(windows ? 'cmd.exe' : './gradlew', windows ? ['/d', '/c', 'gradlew.bat', ...tasks] : tasks,
  { cwd: 'android', stdio: 'inherit', env });

const output = resolve('release', preview ? 'android-preview' : 'android');
const filename = preview ? 'Ember-android-preview.apk' : androidName;
const path = join(output, filename);
const builds = resolve('android/build/outputs/apk');
mkdirSync(output, { recursive: true });
if (preview) {
  const built = join(builds, 'debug/Ember-debug.apk');
  verifyApk(built, version, true);
  copyFileSync(built, path);
  const hash = createHash('sha256').update(readFileSync(path)).digest('hex');
  writeFileSync(join(output, 'SHA256SUMS-android-preview.txt'), `${hash}  ${filename}\n`);
} else {
  const signed = join(builds, 'release', filename);
  apkSigner(['sign', '--ks', process.env.EMBER_ANDROID_KEYSTORE, '--ks-key-alias', process.env.EMBER_ANDROID_KEY_ALIAS,
    '--ks-pass', 'env:EMBER_ANDROID_STORE_PASSWORD', '--key-pass', 'env:EMBER_ANDROID_KEY_PASSWORD',
    '--v4-signing-enabled', 'false', '--out', signed, join(builds, 'release/Ember-release-unsigned.apk')]);
  verifyApk(signed, version);
  copyFileSync(signed, path);
  checksums(output, 'android', version);
}
console.log(`Verified ${path}`);
