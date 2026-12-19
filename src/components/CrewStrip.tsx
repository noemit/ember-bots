import './crewStrip.css';
import YoloLabel from './YoloLabel';
import * as React from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { springTransition } from '@/lib/animation';
import Blob from '../blob/Blob';
import { moodFrom } from '../blob/mood';
import { seedIdentity } from '../blob/seed';
import { sessionKey } from '../types';
import {
  taskStatusSignal,
  taskIsDone,
  workerStateLabel,
  type ThreadRow,
  type CrewBrickTone,
  type CrewWorkerStatus,
} from '../lib/crew';
import type { AvatarIdentity, BallState, BlobStyle, Session } from '../types';

type Props = {
  /** Every authorized descendant, grouped by its level-one lead. */
  rows: ThreadRow[];
  /** Inspect a thread in its modal, or open its promoted bot in the workspace. */
  onOpenWorker: (session: Session) => void;
  /** Resolve a promoted worker's peer session (same instance) so the brick links to it. */
  peerFor?: (worker: Session) => Session | null;
  /** Blob renderer style for working helpers and promoted bot links. */
  blobStyle: BlobStyle;
  /** Coarse ball state per worker, from the instance's status poll; missing reads as idle. */
  stateFor?: (session: Session) => BallState;
  /** Per-session YOLO data must change identity through memoized ChatView and this strip. */
  autoAcceptByKey?: Readonly<Record<string, boolean>>;
  /** Toggle a worker's auto-accept; omit to render the chip read-only. */
  onToggleYolo?: (session: Session, enabled: boolean) => void;
  /**
   * The blob identity the rail resolves for a promoted bot (project colour, avatar override,
   * scheduled binding), so its chip matches its workspace avatar.
   */
  identityFor?: (session: Session) => AvatarIdentity | undefined;
  /** Retained caller compatibility; neutral rows no longer tint their surfaces by leader. */
  leaderIdentity?: AvatarIdentity;
  /** The leader's title, for the strip's accessible name and the collapsed pill's tooltip. */
  leaderTitle?: string;
};

/** Keep the folded tab compact even when many helpers are working. */
export function WorkingHelpers({ rows, stateFor, peerFor, blobStyle, identityFor }:
  Pick<Props, 'rows' | 'stateFor' | 'peerFor' | 'blobStyle' | 'identityFor'>) {
  const working = rows.filter(({ worker }) => taskStatusSignal(worker, stateFor?.(worker)).tone === 'active').slice(0, 3);
  if (!working.length) return null;
  return (
    <span aria-hidden="true" className="flex items-center -space-x-0.5">
      {working.map(({ worker }) => {
        const target = !worker.task && worker.promotedTo !== undefined ? peerFor?.(worker) ?? worker : worker;
        return <Blob key={sessionKey(worker)} seed={sessionKey(target)} identity={identityFor?.(target)}
          style={blobStyle} size={16} state="active" interactive={false} />;
      })}
    </span>
  );
}

const BRICK_DOT: Record<CrewBrickTone, string> = {
  attention: 'bg-highlight',
  active: 'bg-highlight',
  done: 'bg-success',
  quiet: 'bg-muted-foreground/40',
  failed: 'bg-destructive',
  unknown: 'border border-dashed border-muted-foreground/60',
};

/** The chat and permission buttons supply the row's touch height. */
export const BRICK_CLASS =
  'group/brick flex min-w-0 items-center gap-2 px-2 text-foreground hover:bg-muted/30';

/**
 * One worker, as a brick. Bricks stay memoized so a poll that leaves the strip untouched doesn't
 * re-render (or re-seed a blob for) every one of them; the blob identity is derived here so the
 * caller stays a plain list.
 */
const WorkerBrick = React.memo(function WorkerBrick({
  worker,
  depth,
  groupTitle,
  blobStyle,
  state,
  status,
  auto,
  peer,
  onOpen,
  onToggleYolo,
  identityFor,
}: {
  worker: Session;
  depth: number;
  groupTitle: string;
  blobStyle: BlobStyle;
  state: BallState;
  status: CrewWorkerStatus;
  auto: boolean;
  /** The promoted peer this brick links to; null when the worker isn't promoted or it isn't loaded. */
  peer: Session | null;
  onOpen: (session: Session) => void;
  onToggleYolo?: (session: Session, enabled: boolean) => void;
  identityFor?: (session: Session) => AvatarIdentity | undefined;
}) {
  // A promoted brick is a link to the peer fork; without the peer loaded it still opens the worker.
  const promoted = worker.promotedTo !== undefined;
  const linkTarget = worker.task ? worker : peer ?? worker;
  const signal = taskStatusSignal(worker, state);
  const working = signal.tone === 'active';
  const identity = React.useMemo(
    () => identityFor?.(linkTarget) ?? seedIdentity(sessionKey(linkTarget)),
    [identityFor, linkTarget]
  );
  const mood = React.useMemo(
    () => moodFrom(working ? 'active' : state, worker.needsInput ? 'question' : undefined, false),
    [working, state, worker.needsInput]
  );
  const title = worker.task?.title.trim() || worker.title?.trim() || `Helper ${worker.id}`;
  // The brick's accessible name stays the worker's title — that is what a human, an agent and a test
  // look a worker up by — and the status rides along as its *description*, so a screen reader still
  // announces "Parse config, working" without the name growing a word per row.
  const statusId = React.useId();
  const contextId = React.useId();
  const hint = worker.task ? ('Open source chat for ' + title) : promoted ? ('Open the persistent bot for ' + title) : ('Open ' + title);
  return (
    <motion.li
      layout="position"
      initial={{ opacity: 0, y: -6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.96 }}
      transition={springTransition}
      data-crew-brick=""
      data-worker-status={worker.task?.status ?? status}
      data-task-id={worker.task?.id}
      data-thread-depth={depth}
      data-thread-group={groupTitle}
      className={BRICK_CLASS}
    >
      <button
        type="button"
        onClick={() => onOpen(linkTarget)}
        title={`${hint} — ${signal.word}`}
        aria-label={title}
        aria-describedby={depth > 1 ? statusId + ' ' + contextId : statusId}
        className="group flex min-h-11 min-w-11 flex-1 items-center gap-2 py-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        {working || promoted ? <Blob
          style={blobStyle}
          seed={sessionKey(linkTarget)}
          identity={identity}
          size={working ? 20 : 16}
          mood={mood}
          interactive={false}
        /> : <span aria-hidden="true" className={cn('size-1.5 flex-none rounded-full', BRICK_DOT[signal.tone])} />}
        <span data-tray-preview="" className="line-clamp-2 min-w-0 flex-1 text-[13px] leading-5 font-medium [overflow-wrap:anywhere]">
          <span className="group-hover:underline">{title}</span>
          {depth > 1 ? <span className="ml-1.5 text-[11px] font-normal text-muted-foreground" title={'Under ' + groupTitle + ', level ' + depth}>· via {groupTitle}</span> : null}
        </span>
        {depth > 1 ? <span id={contextId} className="sr-only">Under {groupTitle}, level {depth}. </span> : null}
        <span data-tray-meta="" id={statusId} className={cn('flex-none text-[11px] text-muted-foreground', signal.tone === 'attention' && 'font-medium text-highlight', signal.tone === 'failed' && 'text-destructive')}>
          {signal.word}
        </span>
      </button>
      {promoted ? (
        <span
          className="flex-none rounded-sm border border-highlight/50 px-1 text-[9.5px] leading-4 font-semibold text-highlight uppercase"
          title="This helper is a persistent bot now — others can message it by name"
        >
          bot
        </span>
      ) : (
        <>
          {/* YOLO, spelled the way the composer spells it: the same shield, the same word, and the
              same collapse (the word goes at narrow widths, the shield stays). It used to read
              "auto", which named the mechanism rather than the mode, so the same thing looked like
              two different features in the two places it appears. */}
          {auto ? (
            onToggleYolo ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-pressed
                aria-label={`Turn off YOLO mode for ${title}`}
                title="YOLO mode is on for this helper: permission prompts are accepted automatically — click to turn it off"
                onClick={() => onToggleYolo(worker, false)}
                className="min-h-11 min-w-11 flex-none items-center gap-0.5 rounded-sm bg-warning/15 px-1 text-[9.5px] leading-4 font-semibold tracking-wide text-warning uppercase hover:bg-warning/25"
              >
                <YoloLabel small labelClassName="hidden @[420px]:inline" />
              </Button>
            ) : (
              <span
                className="flex flex-none items-center gap-0.5 px-1 text-[9.5px] leading-4 font-semibold text-warning uppercase"
                title="YOLO mode is on for this helper"
              >
                <YoloLabel small labelClassName="hidden @[420px]:inline" />
              </span>
            )
          ) : onToggleYolo ? (
            // Off is not worth a chip in a wrapped row of bricks: the control is there on hover
            // (and for a keyboard as soon as it is focused), and the on state is what must read.
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-pressed={false}
              aria-label={`Turn on YOLO mode for ${title}`}
              title="Turn on YOLO mode for this helper"
              onClick={() => onToggleYolo(worker, true)}
              className="min-h-11 min-w-11 flex-none items-center gap-0.5 rounded-sm px-1 text-[9.5px] leading-4 font-semibold tracking-wide text-muted-foreground uppercase opacity-100 [@media(min-width:640px)_and_(hover:hover)_and_(pointer:fine)]:opacity-0 max-sm:opacity-100 hover:text-foreground focus-visible:opacity-100 group-focus-within/brick:opacity-100 group-hover/brick:opacity-100"
            >
              <YoloLabel small labelClassName="hidden @[420px]:inline" />
            </Button>
          ) : null}
        </>
      )}
    </motion.li>
  );
});

/**
 * Every descendant is represented once. Quiet legacy groups fold together under Inactive Helpers;
 * a blocked or working child keeps its parent group visible.
 */
const CrewStrip = React.memo(function CrewStrip({
  rows,
  onOpenWorker,
  peerFor,
  blobStyle,
  stateFor,
  autoAcceptByKey,
  onToggleYolo,
  identityFor,
  leaderTitle,
}: Props) {
  const [inactiveOpen, setInactiveOpen] = React.useState(false);
  const inactiveId = React.useId();
  const inactiveGroup = React.useRef<HTMLLIElement>(null);
  React.useLayoutEffect(() => {
    // Expanding the last row of a full tray would otherwise reveal nothing in view.
    if (inactiveOpen) inactiveGroup.current?.scrollIntoView({ block: 'nearest' });
  }, [inactiveOpen]);
  if (rows.length === 0) return null;

  const groupLive = new Set<string>();
  for (const row of rows) {
    const state = stateFor?.(row.worker) ?? (row.worker.needsInput ? 'needs-input' : 'unknown');
    const status = workerStateLabel(row.worker, { state });
    if (row.worker.task || (status !== 'idle' && status !== 'reported') || row.worker.promotedTo) {
      groupLive.add(sessionKey(row.group));
    }
  }
  const visible: ThreadRow[] = [];
  const inactive: ThreadRow[] = [];
  for (const row of rows) {
    const fold = row.worker.task ? taskIsDone(row.worker) : !groupLive.has(sessionKey(row.group));
    (fold ? inactive : visible).push(row);
  }
  const brick = ({ worker, depth, group }: ThreadRow) => {
    const state = stateFor?.(worker) ?? (worker.needsInput ? 'needs-input' : 'unknown');
    return <WorkerBrick
      key={sessionKey(worker) + (worker.task?.id ?? '')}
      worker={worker}
      depth={depth}
      groupTitle={group.title?.trim() || `Helper ${group.id}`}
      blobStyle={blobStyle}
      state={state}
      status={workerStateLabel(worker, { state })}
      auto={autoAcceptByKey?.[sessionKey(worker)] === true}
      peer={worker.promotedTo !== undefined ? peerFor?.(worker) ?? null : null}
      onOpen={onOpenWorker}
      onToggleYolo={onToggleYolo}
      identityFor={identityFor}
    />;
  };
  return (
    <div role="group" aria-label={leaderTitle ? `Helpers for ${leaderTitle}` : 'Helpers'} className="group/strip @container min-w-0">
      <ul tabIndex={0} aria-label="Helper chats, grouped by lead"
        className="crew-helper-list max-h-48 min-w-0 list-none overflow-y-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
        <AnimatePresence initial={false} mode="popLayout">{visible.map(brick)}</AnimatePresence>
        {inactive.length > 0 ? (
          <li ref={inactiveGroup}>
            <button type="button" onClick={() => setInactiveOpen((open) => !open)} aria-expanded={inactiveOpen} aria-controls={inactiveId}
              title={inactiveOpen ? 'Hide inactive helpers' : 'Show inactive helpers'}
              className="ml-auto flex min-h-11 min-w-11 items-center px-2 text-[11px] text-muted-foreground hover:text-foreground aria-expanded:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
              Inactive Helpers ({inactive.length})
            </button>
            <ul id={inactiveId} hidden={!inactiveOpen} aria-label="Inactive Helpers" className="crew-helper-list list-none">
              {inactiveOpen ? inactive.map(brick) : null}
            </ul>
          </li>
        ) : null}
      </ul>
    </div>
  );
});

export default CrewStrip;
