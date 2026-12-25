import type { UpdateSnapshot } from '../types';

/** Quiet check results belong in Settings, not in an attention chip. */
export default function UpdateCheckSummary({ snapshot }: { snapshot: UpdateSnapshot | null | undefined }) {
  if (snapshot === null) return <p className="text-xs text-muted-foreground">Ember is reading the desktop update status…</p>;
  if (snapshot === undefined) return <p className="text-xs text-muted-foreground">Ember could not read its desktop update status. Restart Ember to try again, or open Releases below.</p>;
  const showIdleResult = snapshot.supported && snapshot.phase === 'idle';
  const result = snapshot.lastCheckResult === 'failed' ? 'Ember could not check GitHub. Check your connection, then choose Check for updates.'
    : snapshot.lastCheckResult === 'available' ? 'A newer stable Ember release is available.'
    : snapshot.lastCheckResult === 'current' ? 'Ember is up to date with the stable GitHub release.' : 'Ember has not checked GitHub yet.';
  return <div className="space-y-1 text-xs text-muted-foreground">
    <p>Installed: Ember {snapshot.currentVersion || 'version unavailable'}</p>
    {showIdleResult ? <p role="status">{result}</p> : null}
    {snapshot.lastCheckedAt ? <p>Last check: <time dateTime={new Date(snapshot.lastCheckedAt).toISOString()}>{new Date(snapshot.lastCheckedAt).toLocaleString()}</time></p> : null}
  </div>;
}
