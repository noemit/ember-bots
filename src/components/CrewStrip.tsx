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
  taskIsUnfinished,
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
  /** Blob renderer style for promoted bot links; unpromoted threads have no avatar. */
  blobStyle: BlobStyle;
  /** Coarse ball state per worker, from the instance's status poll; missing reads as idle. */
  stateFor?: (session: Session) => BallState;
  /** Per-session YOLO data must change identity through memoized ChatView and this strip. */
  autoAcceptByKey?: Readonly<Record<string, boolean>>;
  /** Toggle a worker's auto-accept; omit to render the chip read-only. */
  onToggleYolo?: (session: Session, enabled: boolean) => void;
  /**
   * The blob identity the rail resolves for a promoted bot (project colour, avatar override,
   * scheduled binding), so its chip matches its workspace avatar. Threads draw no blob.
   */
  identityFor?: (session: Session) => AvatarIdentity | undefined;
  /** Retained caller compatibility; neutral rows no longer tint their surfaces by leader. */
  leaderIdentity?: AvatarIdentity;
  /** The leader's title, for the strip's accessible name and the collapsed pill's tooltip. */
  leaderTitle?: string;
};

/**
 * The compact status signal: a 6px dot for the states that only need a colour, the word itself for
 * `needs input`. `unknown` draws a hollow dashed ring — the same "no verdict" reading its dashed
 * badge had.
 */
const BRICK_DOT: Record<CrewBrickTone, string> = {
  // Not used for `attention` (it prints its word), kept so the map stays total.
  attention: 'bg-highlight',
  active: 'bg-highlight',
  done: 'bg-success',
  quiet: 'bg-muted-foreground/40',
  failed: 'bg-destructive',
  unknown: 'border border-dashed border-muted-foreground/60',
};

/** Flat thread rows share the queue's readable preview and fine separators. */
export const BRICK_CLASS =
  'group/brick flex flex-wrap min-w-0 items-start gap-1 px-1.5 py-2 text-[12.5px] text-foreground';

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
  // Only promoted bots draw an avatar. Resolve the same identity their workspace uses;
  // the thread chip's inherited leader tint must not recolour that bot.
  const identity = React.useMemo(
    () => identityFor?.(linkTarget) ?? seedIdentity(sessionKey(linkTarget)),
    [identityFor, linkTarget]
  );
  const mood = React.useMemo(
    () => moodFrom(state, worker.needsInput ? 'question' : undefined, false),
    [state, worker.needsInput]
  );
  const title = worker.task?.title.trim() || worker.title?.trim() || `Worker ${worker.id}`;
  const signal = taskStatusSignal(worker, state);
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
        className="flex min-h-11 min-w-11 flex-1 items-start gap-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {promoted ? <Blob
          style={blobStyle}
          seed={sessionKey(linkTarget)}
          identity={identity}
          size={16}
          mood={mood}
          interactive={false}
        /> : null}
        <span className="min-w-0 flex-1">
          <span data-tray-preview="" className="line-clamp-2 leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]">{title}</span>
          {depth > 1 ? <span id={contextId} className="sr-only">Under {groupTitle}, level {depth}. </span> : null}
          <span data-tray-meta="" className="mt-1 flex items-center gap-1.5 text-[10.5px] leading-4 text-muted-foreground">
            <span aria-hidden="true" className={cn('size-1.5 flex-none rounded-full', BRICK_DOT[signal.tone])} />
            <span id={statusId} className={cn('flex-none', signal.tone === 'attention' && 'font-medium text-highlight', signal.tone === 'failed' && 'text-destructive')}>
              {signal.word}
            </span>
            {depth > 1 ? <span className="truncate" title={'Under ' + groupTitle + ', level ' + depth}>· via {groupTitle}</span> : null}
          </span>
        </span>
      </button>
      {promoted ? (
        <span
          className="flex-none rounded-sm border border-highlight/50 px-1 text-[9.5px] leading-4 font-semibold text-highlight uppercase"
          title="This task’s worker is a persistent bot now — others can message it by name"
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
                title="YOLO mode is on for this worker: permission prompts are accepted automatically — click to turn it off"
                onClick={() => onToggleYolo(worker, false)}
                className="min-h-11 min-w-11 flex-none items-center gap-0.5 rounded-sm bg-warning/15 px-1 text-[9.5px] leading-4 font-semibold tracking-wide text-warning uppercase hover:bg-warning/25"
              >
                <YoloLabel small labelClassName="hidden @[420px]:inline" />
              </Button>
            ) : (
              <span
                className="flex flex-none items-center gap-0.5 px-1 text-[9.5px] leading-4 font-semibold text-warning uppercase"
                title="YOLO mode is on for this worker"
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
              title="Turn on YOLO mode for this worker"
              onClick={() => onToggleYolo(worker, true)}
              className="min-h-11 min-w-11 flex-none items-center gap-0.5 rounded-sm px-1 text-[9.5px] leading-4 font-semibold tracking-wide text-muted-foreground uppercase opacity-100 [@media(min-width:640px)_and_(hover:hover)_and_(pointer:fine)]:opacity-0 max-sm:opacity-100 hover:text-foreground focus-visible:opacity-100 group-focus-within/brick:opacity-100 group-hover/brick:opacity-100"
            >
              <YoloLabel small labelClassName="hidden @[420px]:inline" />
            </Button>
          ) : null}
        </>
      )}
      {taskIsUnfinished(worker) ? <p className="basis-full px-1 text-[11px] text-muted-foreground">The worker paused before finishing. Open its source chat to review the outcome and decide how to continue.</p> : null}
      {(taskIsDone(worker) || taskIsUnfinished(worker)) && worker.task?.completion ? (
        <details className="min-w-0 basis-full text-[11px] text-muted-foreground">
          <summary className="min-h-11 min-w-11 cursor-pointer content-center rounded-sm px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            Outcome details
          </summary>
          <dl className="space-y-2 px-1 pb-2 whitespace-pre-wrap [overflow-wrap:anywhere]">
            <div><dt className="font-medium text-foreground">Summary</dt><dd>{worker.task.completion.summary}</dd></div>
            <div><dt className="font-medium text-foreground">Evidence</dt><dd>{worker.task.completion.evidence}</dd></div>
            <div><dt className="font-medium text-foreground">{taskIsUnfinished(worker) ? 'Next steps' : 'Remaining'}</dt><dd>{worker.task.completion.remaining}</dd></div>
          </dl>
        </details>
      ) : null}
    </motion.li>
  );
});

/**
 * Every descendant is represented once. A quiet level-one group stays behind Previous together;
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
  const [previousOpen, setPreviousOpen] = React.useState(false);
  const [doneOpen, setDoneOpen] = React.useState(false);
  const doneId = React.useId();
  const previousId = React.useId();
  if (rows.length === 0) return null;

  const groupLive = new Set<string>();
  for (const row of rows) {
    const state = stateFor?.(row.worker) ?? (row.worker.needsInput ? 'needs-input' : 'unknown');
    const status = workerStateLabel(row.worker, { state });
    if (row.worker.task || (status !== 'idle' && status !== 'reported') || row.worker.promotedTo) {
      groupLive.add(sessionKey(row.group));
    }
  }
  const done = rows.filter((row) => taskIsDone(row.worker));
  const visible = rows.filter((row) => !taskIsDone(row.worker) && (row.worker.task || groupLive.has(sessionKey(row.group))));
  const previous = rows.filter((row) => !row.worker.task && !groupLive.has(sessionKey(row.group)));
  const brick = ({ worker, depth, group }: ThreadRow) => {
    const state = stateFor?.(worker) ?? (worker.needsInput ? 'needs-input' : 'unknown');
    return <WorkerBrick
      key={sessionKey(worker) + (worker.task?.id ?? '')}
      worker={worker}
      depth={depth}
      groupTitle={group.title?.trim() || `Worker ${group.id}`}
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
    <div role="group" aria-label={leaderTitle ? `Tasks for ${leaderTitle}` : 'Tasks'} className="group/strip @container min-w-0">
      <ul tabIndex={0} aria-label="Task source chats, grouped by lead"
        className="crew-task-grid max-h-48 min-w-0 list-none overflow-y-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
        <AnimatePresence initial={false} mode="popLayout">{visible.map(brick)}</AnimatePresence>
        {done.length > 0 ? (
          <li className="crew-task-history min-w-0">
            <button type="button" onClick={() => setDoneOpen((open) => !open)} aria-expanded={doneOpen} aria-controls={doneId}
              className="flex min-h-11 w-full min-w-11 items-center gap-2 px-1.5 py-2 text-[11px] text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
              Completed {done.length}
              <span aria-hidden="true" className="disclosure-mark" />
            </button>
            <div id={doneId} hidden={!doneOpen} role="group" aria-label="Completed tasks">
              <p className="px-1.5 pb-1 text-[10.5px] text-muted-foreground">Workers reported these tasks complete. Completion is not coordinator verification.</p>
              <ul className="crew-task-grid list-none">{doneOpen ? done.map(brick) : null}</ul>
            </div>
          </li>
        ) : null}
        {previous.length > 0 ? (
          <li className="crew-task-history min-w-0">
            <button type="button" onClick={() => setPreviousOpen((open) => !open)} aria-expanded={previousOpen} aria-controls={previousId}
              title={previousOpen ? 'Hide previous worker chats' : `${previous.length} previous worker ${previous.length === 1 ? 'chat' : 'chats'}`}
              className="flex min-h-11 w-full min-w-11 items-center gap-2 px-1.5 py-2 text-[11px] text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
              {previousOpen ? 'hide previous' : `+${previous.length} previous`}
              <span aria-hidden="true" className="disclosure-mark" />
            </button>
            <ul id={previousId} hidden={!previousOpen} aria-label="Previous worker chats" className="crew-task-grid list-none">
              <AnimatePresence initial={false} mode="popLayout">{previousOpen ? previous.map(brick) : []}</AnimatePresence>
            </ul>
          </li>
        ) : null}
      </ul>
    </div>
  );
});

export default CrewStrip;
