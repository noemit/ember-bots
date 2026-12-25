import { projectForSession, projectIdentityKey } from '../blob/seed';
import { isWorker } from './crew';
import { sessionKey } from '../types';
import type { Project, Session } from '../types';

export type ProjectEntry = {
  kind: 'project';
  /** `projectIdentityKey(instanceId, project.id)`. */
  id: string;
  instanceId: string;
  project: Project;
  /** Active sessions in the project, most recent first. */
  sessions: Session[];
  /** Most recent session activity, or the project's last-opened time when empty. */
  updated: number;
};

export type SessionEntry = {
  kind: 'session';
  /** `sessionKey(session)`. */
  id: string;
  session: Session;
  updated: number;
};

export type RailEntry = ProjectEntry | SessionEntry;

const byRecency = (a: Session, b: Session) => (b.updated ?? 0) - (a.updated ?? 0);

const nameOf = (entry: RailEntry): string =>
  entry.kind === 'project' ? entry.project.name : entry.session.title ?? entry.session.id;

/**
 * Builds the rail's single recency-ordered list. Sessions that sit inside a configured project
 * (`projectForSession`) group under that project's card; everything else stays a standalone row.
 * Project cards and standalone rows interleave by most-recent activity.
 *
 * Only projects that own at least one of the given sessions appear: an empty project has nothing
 * to open, and starting one is the New-agent flow's job. The archive screen groups archived
 * sessions the same way.
 */
export const buildRailEntries = (
  sessions: Session[],
  projectsByInstance: Record<string, Project[]>
): RailEntry[] => {
  const projects = new Map<string, ProjectEntry>();
  const standalone: SessionEntry[] = [];

  sessions.forEach((session) => {
    const project = projectForSession(session, projectsByInstance[session.instanceId] ?? []);
    if (project) {
      const id = projectIdentityKey(session.instanceId, project.id);
      const existing = projects.get(id);
      if (existing) existing.sessions.push(session);
      else {
        projects.set(id, {
          kind: 'project',
          id,
          instanceId: session.instanceId,
          project,
          sessions: [session],
          updated: session.updated ?? 0,
        });
      }
    } else {
      standalone.push({
        kind: 'session',
        id: sessionKey(session),
        session,
        updated: session.updated ?? 0,
      });
    }
  });

  const entries: RailEntry[] = [...projects.values(), ...standalone];
  entries.forEach((entry) => {
    if (entry.kind !== 'project') return;
    entry.sessions.sort(byRecency);
    entry.updated = entry.sessions[0]?.updated ?? 0;
  });
  entries.sort((a, b) => {
    if (b.updated !== a.updated) return b.updated - a.updated;
    return nameOf(a).localeCompare(nameOf(b)) || a.id.localeCompare(b.id);
  });
  return entries;
};

export type VisibleRailFilter = {
  /** Known instance ids (keeps removed endpoints out). Omit to accept all instances. */
  knownInstanceIds?: ReadonlySet<string>;
  /** Instance ids hidden via the Instances menu. */
  hiddenInstanceIds?: ReadonlySet<string>;
  /** Snoozed session keys (tucked in the Snoozed section, not in the main rail). */
  snoozedKeys?: ReadonlySet<string>;
  /** Recency window in hours; 0 means all time. */
  sessionWindowHours: number;
  /** Reference epoch ms for the recency cutoff (defaults to Date.now()). */
  now?: number;
};

/**
 * Filter a raw per-instance session map down to the sessions actually visible in the main rail
 * right now (excluding archived rows, crew workers, hidden/removed instances, snoozed sessions,
 * and sessions older than `sessionWindowHours`). Keeps `archivedKeys` so `nextSessionAfterArchive`
 * can still find the hidden session's rail position before rotating forward.
 */
export const visibleRailSessionsForArchive = (
  sessionsByInstance: Readonly<Record<string, readonly Session[]>>,
  filter: VisibleRailFilter,
  archivedKeys: ReadonlySet<string> = new Set()
): Session[] => {
  const now = filter.now ?? Date.now();
  const cutoff = filter.sessionWindowHours > 0 ? now - filter.sessionWindowHours * 3_600_000 : 0;
  return Object.entries(sessionsByInstance)
    .filter(
      ([instanceId]) =>
        (!filter.knownInstanceIds || filter.knownInstanceIds.has(instanceId)) &&
        !filter.hiddenInstanceIds?.has(instanceId)
    )
    .flatMap(([, list]) => list)
    .filter((session) => {
      if (session.archived || isWorker(session)) return false;
      const key = sessionKey(session);
      if (archivedKeys.has(key)) return true;
      if (filter.snoozedKeys?.has(key)) return false;
      return !cutoff || (session.updated ?? 0) >= cutoff;
    });
};

/**
 * The session to show after archiving one: "next, please" rather than an exit to Home.
 *
 * Walks the rail's own order forward from the archived session (wrapping once), skipping anything
 * that cannot be read — archived rows, crew workers — and preferring a session that is *not* a
 * closed column, since those are deliberately put away. Only when nothing else is left does
 * it return a closed one, and `null` when the rail itself is empty.
 *
 * The list must be the one the person is looking at: call this *before* the archive is applied,
 * because archiving bumps `updated` and would sort the archived session to the top.
 */
export const nextSessionAfterArchive = (
  archived: Session,
  sessions: readonly Session[],
  projectsByInstance: Record<string, Project[]>,
  minimizedKeys: ReadonlySet<string> = new Set(),
  excludeKeys: ReadonlySet<string> = new Set()
): Session | null => {
  const key = sessionKey(archived);
  const order = buildRailEntries(
    sessions.filter((session) => !session.archived && !isWorker(session)),
    projectsByInstance
  ).flatMap((entry) =>
    entry.kind === 'project' ? entry.sessions : [entry.session]
  );
  const start = order.findIndex((session) => sessionKey(session) === key);
  const from = start >= 0 ? start + 1 : 0;
  const rotated = [...order.slice(from), ...order.slice(0, from)];
  const eligible = (session: Session): boolean => {
    const candidateKey = sessionKey(session);
    return !session.archived && !isWorker(session) && candidateKey !== key && !excludeKeys.has(candidateKey);
  };
  return (
    rotated.find((session) => eligible(session) && !minimizedKeys.has(sessionKey(session))) ??
    rotated.find(eligible) ??
    null
  );
};

export type BlobStrip = {
  size: number;
  /** How many blobs to draw; the rest are represented by `overflow`. */
  visible: number;
  overflow: number;
};

/**
 * How a project card's blob strip lays out: full size for a handful, shrinking toward `minSize`
 * as the count grows, and a `+N` overflow chip once even the minimum size no longer fits.
 * `minItemWidth` widens each item's footprint when chrome beneath the blob (the title label)
 * needs more room than the blob itself.
 */
export const blobStripLayout = (
  count: number,
  availableWidth: number,
  maxSize = 30,
  minSize = 18,
  gap = 4,
  minItemWidth = 0
): BlobStrip => {
  if (count <= 0) return { size: maxSize, visible: 0, overflow: 0 };
  const size = count <= 4 ? maxSize : Math.max(minSize, maxSize - (count - 4) * 2);
  const item = Math.max(size, minItemWidth);
  let visible = count;
  while (visible > 1) {
    const overflow = count - visible;
    const chipWidth = overflow > 0 ? Math.max(size, 22) : 0;
    const total =
      visible * item + (visible - 1) * gap + (overflow > 0 ? gap + chipWidth : 0);
    if (total <= availableWidth) break;
    visible -= 1;
  }
  return { size, visible, overflow: count - visible };
};

/**
 * Notes are parked against one session, not shared across a project: a note is usually a thought
 * about *this* conversation ("for later, in here"), and a project-wide bucket meant it surfaced in
 * every other session in the folder. Stored under the session key, so the same text can be parked
 * independently in two sessions.
 */
export const notesKeyForSession = (session: Session): string => sessionKey(session);
