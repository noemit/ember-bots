/**
 * Notarize the macOS build, as part of `electron-builder`'s `afterSign` hook.
 *
 * Only dist:mac may submit. Local packaging never submits, even on a release machine.
 * A release needs credentials, an Accepted response and a validated ticket on the app.
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');

/** Remove any `--password <value>` argument or literal secret string from error diagnostics. */
const sanitizeNotarizeText = (text, secrets = []) => {
  let out = String(text ?? '').replace(/(--password\s+)\S+/g, '$1***');
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length > 0) {
      out = out.split(secret).join('***');
    }
  }
  return out;
};

/**
 * Build `notarytool submit` args, preferring a Keychain profile (`APPLE_KEYCHAIN_PROFILE` or
 * `NOTARY_KEYCHAIN_PROFILE`) so no password is ever placed in child-process argv.
 */
const buildNotaryArgs = (zipPath, env = process.env) => {
  const keychainProfile = (env.APPLE_KEYCHAIN_PROFILE || env.NOTARY_KEYCHAIN_PROFILE)?.trim();
  if (keychainProfile) {
    return {
      mode: 'keychain',
      secrets: [keychainProfile],
      args: ['notarytool', 'submit', zipPath, '--keychain-profile', keychainProfile, '--wait', '--output-format', 'json'],
    };
  }
  const appleId = env.APPLE_ID?.trim();
  const applePassword = (env.APPLE_PASSWORD || env.APPLE_APP_SPECIFIC_PASSWORD)?.trim();
  const teamId = env.APPLE_TEAM_ID?.trim();
  if (!appleId || !applePassword || !teamId) return null;
  return {
    mode: 'password',
    applePassword,
    secrets: [applePassword, appleId, teamId],
    args: [
      'notarytool',
      'submit',
      zipPath,
      '--apple-id',
      appleId,
      '--team-id',
      teamId,
      '--password',
      applePassword,
      '--wait',
      '--output-format',
      'json',
    ],
  };
};

/** Run a command, redacting secrets from both log output and any thrown failure diagnostic. */
const run = (command, args, options = {}, secrets = []) => {
  const printable = sanitizeNotarizeText([command, ...args].join(' '), secrets);
  console.log(`[notarize] $ ${printable}`);
  try {
    return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options });
  } catch (error) {
    const err = error && typeof error === 'object' ? error : {};
    const exitStatus = typeof err.status === 'number' ? err.status : 1;
    const rawDetail = [err.stderr, err.stdout, err.message]
      .map((part) => (Buffer.isBuffer(part) ? part.toString('utf8') : typeof part === 'string' ? part : ''))
      .find((part) => part.trim().length > 0);
    const detail = sanitizeNotarizeText(rawDetail || `${command} exited with status ${exitStatus}`, secrets).trim();
    const sanitized = new Error(`notarization command failed (exit ${exitStatus}): ${detail}`);
    sanitized.status = exitStatus;
    throw sanitized;
  }
};

exports.sanitizeNotarizeText = sanitizeNotarizeText;
exports.buildNotaryArgs = buildNotaryArgs;
exports.run = run;

const acceptedSubmission = (result) => {
  let outcome;
  try {
    outcome = JSON.parse(result);
  } catch {
    throw new Error('Cannot verify notarization. Check the submission in notarytool before retrying.');
  }
  if (outcome?.status !== 'Accepted') {
    throw new Error('Apple did not confirm notarization. Check the submission in notarytool before retrying.');
  }
};
exports.acceptedSubmission = acceptedSubmission;

exports.default = async function notarizeApp(context) {
  const { electronPlatformName, appOutDir, packager } = context;
  if (electronPlatformName !== 'darwin' || process.env.EMBER_RELEASE !== '1') return;

  const appId = packager?.appInfo?.productFilename ?? 'Ember';
  const appPath = path.join(appOutDir, `${appId}.app`);
  if (!fs.existsSync(appPath)) {
    throw new Error(`Cannot notarize the release: no app bundle at ${appPath}.`);
  }

  // The zip is what `notarytool` wants: it walks a bundle, and a bare .app directory is not a form it
  // accepts. Built outside the output tree so `electron-builder`'s own zip is not disturbed.
  const staging = fs.mkdtempSync(path.join(tmpdir(), 'ember-notarize-'));
  const zipPath = path.join(staging, `${appId}.zip`);
  try {
    const submit = buildNotaryArgs(zipPath);
    if (!submit) {
      throw new Error(
        'Cannot notarize the release. Set APPLE_KEYCHAIN_PROFILE or supply APPLE_ID, ' +
        'APPLE_PASSWORD (an app-specific password) and APPLE_TEAM_ID.'
      );
    }
    if (submit.mode === 'password' && !/^[a-z]{4}-[a-z]{4}-[a-z]{4}-[a-z]{4}$/i.test(submit.applePassword)) {
      console.warn('[notarize] Check that APPLE_PASSWORD is an app-specific password (xxxx-xxxx-xxxx-xxxx).');
    }
    run('ditto', ['-c', '-k', '--keepParent', appPath, zipPath]);
    acceptedSubmission(run('xcrun', submit.args, {}, submit.secrets));
    console.log('[notarize] accepted');

    // Staple the *app*, not the temporary zip: the ticket has to live inside the bundle that ships,
    // so a first launch with no network still validates.
    run('xcrun', ['stapler', 'staple', appPath]);
    run('xcrun', ['stapler', 'validate', appPath]);
    console.log('[notarize] stapled and validated the app bundle');
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
};
