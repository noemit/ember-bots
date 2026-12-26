import { isWorker } from './crew';
import { sessionKey, type Session } from '../types';

/** Keep a selected chat outside the recency window without replacing a newer list entry. */
export function activeRailSessions(sessions: Session[], selected?: Session | null): Session[] {
  const unique = new Map(sessions.map(session => [sessionKey(session), session]));
  if (selected && !unique.has(sessionKey(selected))) unique.set(sessionKey(selected), selected);
  return [...unique.values()].filter(session => !session.archived && !isWorker(session));
}
