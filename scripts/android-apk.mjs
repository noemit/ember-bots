import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

export const androidName = 'Ember-android.apk';

export function requiresAndroid(version) {
  const [major, minor] = version.split('.').map(Number);
  return major > 1 || (major === 1 && minor >= 28);
}

function tool(name) {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  if (!sdk) throw new Error('Set ANDROID_HOME to an Android SDK with Build Tools 35.0.0.');
  return join(sdk, 'build-tools', '35.0.0', name);
}

export function apkSigner(args) {
  const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin', 'java') : 'java';
  return execFileSync(java, ['-jar', tool('lib/apksigner.jar'), ...args], { encoding: 'utf8' });
}

export function releaseFingerprint() {
  const pin = process.env.EMBER_ANDROID_CERT_SHA256?.replaceAll(':', '').toLowerCase();
  if (!pin || !/^[a-f0-9]{64}$/.test(pin)) {
    throw new Error('Set EMBER_ANDROID_CERT_SHA256 from the independently recorded release certificate.');
  }
  return pin;
}

// Check final signed bytes again when the draft is downloaded, not just on the signing machine.
export function verifyApk(path, version, preview = false) {
  const pin = preview ? null : releaseFingerprint();
  const [major, minor, patch] = version.split('.').map(Number);
  const code = major * 1_000_000 + minor * 1000 + patch;
  const id = preview ? 'dev.ember.app.preview' : 'dev.ember.app';
  const name = preview ? `${version}-preview` : version;
  const info = execFileSync(tool('aapt2'), ['dump', 'badging', path], { encoding: 'utf8' });
  if (!info.startsWith(`package: name='${id}' versionCode='${code}' versionName='${name}'`) ||
      info.includes('application-debuggable') || info.includes('native-code:') ||
      !info.includes("launchable-activity: name='dev.ember.app.MainActivity'")) {
    throw new Error(`Expected a non-debuggable universal ${id} APK for ${name} (${code}).`);
  }
  const signature = apkSigner(['verify', '--verbose', '--print-certs', path]);
  if (!/^Verified using v2 scheme .*: true$/m.test(signature) || !/^Number of signers: 1$/m.test(signature)) {
    throw new Error('Android needs a valid APK v2 signature from exactly one signer.');
  }
  if (pin && (signature.match(/^Signer #1 certificate SHA-256 digest: ([a-f0-9]+)$/m)?.[1] !== pin ||
      /^Signer #1 certificate DN: .*CN=Android Debug/im.test(signature))) {
    throw new Error('The APK does not match the trusted Android release signing identity.');
  }
}
