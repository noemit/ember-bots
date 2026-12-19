# Ember on Android

For connecting a phone, see [Android APK setup](instances.md#android-apk). The APK contains a
small native connection screen and uses Android System WebView to display the phone UI served
by your desktop. No second renderer, local model, Kiln binary or provider credentials ship in
the APK. The desktop supplies the current interface when you connect.

## Build a preview

Use JDK 17, Android SDK Platform 36, Build Tools 35.0.0 and Platform Tools. Set `JAVA_HOME` and
`ANDROID_HOME` to their installation directories. Use the project's Node and Bun versions and
install the root dependencies with `bun install --frozen-lockfile`. The checked-in Gradle wrapper
pins Gradle and verifies its download. The first build downloads the Android plugin and test tools.

```sh
bun run dist:android:local
adb -s <test-device> install -r release/android-preview/Ember-android-preview.apk
```

The preview uses the local Android debug signing identity, has debugging disabled and installs as
`dev.ember.app.preview`. Its checksum is `release/android-preview/SHA256SUMS-android-preview.txt`.
Only the preview accepts HTTP on the literal loopback address `127.0.0.1`, for a local test server
via `adb reverse`. Do not enter a real password in that fixture. Both build types accept the
desktop's direct Tailscale IPv4 address (`100.64.0.0/10`, port `57821`) or trusted HTTPS.
The app never retries a failed HTTPS connection over HTTP.
The preview and production apps do not share data or replace each other.

## Build without a signing key

From the repository root, run `android/gradlew -p android test lint assembleRelease`
(`android\gradlew.bat` on Windows). Gradle produces
`android/build/outputs/apk/release/Ember-release-unsigned.apk`. This is an intermediate
for inspection, **not an installable download**. Do not rename it or upload it to Releases.

Android requires a signature even for direct downloads. A self-signed key is sufficient;
no paid certificate or Play Store account is needed. Keep the same key for future updates.
Use the preview to test before a release key is available.

## Sign an authorized release

1. Build from the same reviewed commit as desktop. Android gets `versionName` from the root
   package and `versionCode` from `major * 1000000 + minor * 1000 + patch`. For example,
   `1.28.0` is `1028000`. Check this exceeds every prior public Android code. The minimum is
   Android 8 (API 26); use an up-to-date Android System WebView.
2. Establish an owner-controlled **APK signing key**, not just a Play upload key. Keep an
   encrypted backup and test recovery. Losing this identity can prevent in-place upgrades.
   Independently record its public certificate SHA-256 fingerprint. Do not derive the trusted
   fingerprint from the APK being checked.
3. Supply `EMBER_ANDROID_KEYSTORE` (absolute path outside the repo), `EMBER_ANDROID_KEY_ALIAS`,
   `EMBER_ANDROID_STORE_PASSWORD` and `EMBER_ANDROID_KEY_PASSWORD` through the signing environment.
   Set `EMBER_ANDROID_CERT_SHA256` from the trusted fingerprint. Do not put passwords in Gradle
   properties, command arguments, logs or the repository.
4. Run `bun run dist:android`. This runs tests and lint, builds the unsigned release, signs it
   with the SDK's `apksigner`, and verifies the signer, package, version and build type. Stage
   **only** `release/android/Ember-android.apk` and `release/android/SHA256SUMS-android.txt`.
   For the [combined audit](../RELEASES.md#assembly-and-promotion) use JDK 17, the SDK and the
   public certificate fingerprint. The audit machine does not need the keystore or passwords.

## Device gate

Use an isolated desktop profile. Test direct Tailscale HTTP and private HTTPS separately. Record
the build commit, APK checksum, device, Android and WebView versions and results before promotion.

- Install on a clean device. Check the keyboard, back gesture, sign-in, an existing conversation,
  attachments and an approval. Check that an invalid address or untrusted certificate cannot sign in.
- On an older tablet, use the desktop's direct HTTP address with Tailscale connected on both
  devices. Check sign-in, live replies, reopening the saved address and sign-out without a certificate.
- Background and resume with an unsent draft. Change networks, reconnect and confirm the selected
  chat returns without repeating a send. Check an unreachable host offers a retry.
- Sign out and reopen. Check access requires signing in again. Change computers and check the old
  session is not visible. Android may reclaim a background page; do not promise offline drafts.
- Install over the last release with `adb -s <test-device> install -r <apk>` without clearing data.
  For the first release use a private lower-code build with the same package ID and signing key.
  Verify the saved computer and a valid session survive; check old and new version codes and signer.
  An emulator and the phone web tests do not replace this physical-device pass.
