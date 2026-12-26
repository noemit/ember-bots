import * as React from 'react';
import type { Session } from '../types';

/** A landed summary is success evidence; a 202, shorter page or a disappearing spinner is not. */
export default function ContextCompactionStatus({
  session,
  host,
  onCompact,
  turnBusy = false,
  compacting = false,
  children,
}: {
  session: Session;
  host: string;
  onCompact: () => void;
  turnBusy?: boolean;
  compacting?: boolean;
  children?: React.ReactNode;
}) {
  const seen = React.useRef(session.contextCompaction?.entryId);
  // Historical summaries present on initial mount are baseline, not newly observed compactions.
  const anchored = React.useRef(false);
  const [landed, setLanded] = React.useState<number>();
  const receipt = session.contextCompaction;
  React.useEffect(() => {
    if (receipt && receipt.entryId !== seen.current) {
      seen.current = receipt.entryId;
      if (anchored.current) setLanded(receipt.entryId);
    } else if (session.compacting || session.compactionFailure || session.currentContextEpoch === 'initial') {
      setLanded(undefined);
    }
    anchored.current = true;
  }, [receipt, session.compacting, session.compactionFailure, session.currentContextEpoch]);
  React.useEffect(() => {
    if (landed === undefined) return;
    const timer = window.setTimeout(() => setLanded(undefined), 2500);
    return () => window.clearTimeout(timer);
  }, [landed]);
  if (session.compacting || compacting) return <span role="status">Summarizing earlier messages…</span>;
  if (session.compactionFailure?.trigger === 'overflow' && !turnBusy) {
    return (
      <span role="status">
        {host} couldn't fit this conversation into the model's memory.{' '}
        <button type="button" className="underline" onClick={onCompact}>Retry summary</button>
      </span>
    );
  }
  if (landed !== undefined && !session.compactionFailure) return <span role="status">Summary saved</span>;
  return children ?? null;
}
