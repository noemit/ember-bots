/**
 * The sent-message ledger: a bounded, per-session record of what Ember sent, so a message that
 * vanishes from a later transcript fetch is *noticed* instead of silently lost.
 *
 * Ember already keeps unreconciled optimistic sends alive; this closes the other half — a send
 * that reconciled to a server copy and then disappeared from a refresh (a bad full fetch, a race,
 * a compaction). On each transcript commit we check the ledger and surface a notice + a console
 * warning for anything missing. The record is client-side only; it never fights the server.
 */
import type { ChatMessage } from '../types';

export type SentRecord = { id: string; text: string; at: number };
export type SentLedger = Map<string, SentRecord[]>;

/** How long a send is watched before it's assumed stable and dropped from the ledger. */
export const SENT_LEDGER_TTL_MS = 5 * 60_000;
/** Ignore a send for this long so a normal fetch race isn't flagged. */
export const SENT_LEDGER_GRACE_MS = 8_000;
/**
 * How long a *pending* send is trusted.
 *
 * Pending means "the transcript's echo of this is still on its way". A placed send's echo lands on
 * the next read; a steer's waits for a turn boundary, which is why this is generous rather than
 * tight. Past it the record is reported like any other, because a bubble that never reconciled may
 * be the only trace of the message that was ever shown.
 */
export const PENDING_SEND_TTL_MS = 2 * 60_000;
const MAX_PER_SESSION = 50;

export const recordSent = (ledger: SentLedger, key: string, record: SentRecord): void => {
  const list = ledger.get(key) ?? [];
  list.push(record);
  while (list.length > MAX_PER_SESSION) list.shift();
  ledger.set(key, list);
};

/**
 * Sent messages that are past the grace period and no longer present in the transcript — by id or
 * by outgoing shape — so nothing on the wire corroborates them any more. Prunes records older than
 * the TTL as a side effect.
 *
 * A pending id no longer hides a record for ever: pending is only trusted while the echo could still
 * be on its way (`PENDING_SEND_TTL_MS`). The message that spent its life as an optimistic bubble
 * with no server copy is exactly the one this exists to notice.
 */
export const missingSent = (
  ledger: SentLedger,
  key: string,
  messages: readonly ChatMessage[],
  pendingIds: ReadonlySet<string>,
  now: number
): SentRecord[] => {
  const list = ledger.get(key);
  if (!list || list.length === 0) return [];
  const fresh = list.filter((record) => now - record.at <= SENT_LEDGER_TTL_MS);
  if (fresh.length !== list.length) ledger.set(key, fresh);
  if (fresh.length === 0) return [];

  const candidates = new Map<string, SentRecord>();
  const needed = new Map<string, number>();
  for (const record of fresh) {
    const age = now - record.at;
    if (age < SENT_LEDGER_GRACE_MS) continue;
    // Still pending, and young enough that its echo is plausibly on the way.
    if (pendingIds.has(record.id) && age < PENDING_SEND_TTL_MS) continue;
    candidates.set(record.id, record);
    needed.set(record.text, (needed.get(record.text) ?? 0) + 1);
  }
  if (!candidates.size) return [];

  // One row covers one send. Reserve exact ids (including sends still in grace)
  // before matching anonymous echoes by text, without indexing the whole chat.
  const reserved = fresh.length === candidates.size ? null : new Set(fresh.map(record => record.id));
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    const direct = candidates.get(message.id);
    if (direct) candidates.delete(message.id);
    else if (message.role !== 'user' || reserved?.has(message.id)) continue;
    const text = direct?.text ?? message.text;
    const count = needed.get(text);
    if (!count || (!direct && message.parts.some(part => part.type === 'file'))) continue;
    if (count === 1) needed.delete(text);
    else needed.set(text, count - 1);
    if (!needed.size) return [];
  }

  // Server-assigned ids confirm identical prompts in send order.
  const missing: SentRecord[] = [];
  for (let i = fresh.length - 1; i >= 0; i--) {
    const record = fresh[i];
    const count = needed.get(record.text);
    if (!count || !candidates.has(record.id)) continue;
    missing.push(record);
    needed.set(record.text, count - 1);
  }
  return missing.reverse();
};
