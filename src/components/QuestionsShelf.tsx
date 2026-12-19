import * as React from 'react';
import type { QuestionAnswers, QuestionRequest } from '../types';
import { questionKey } from '../lib/threadQuestions';
import {
  formatQuestionAnswerForRequest,
  questionFollowups,
  questionSourceMessage,
  questionSourceTitle,
  questionStatusLabel,
  questionSupervisor,
} from '../lib/asyncQuestions';
import { cn } from '@/lib/utils';
import { Button } from './ui/button';
import { useQuestionMutation, type QuestionAnswerHandler } from '../hooks/useQuestionMutation';
import type { QuestionOpenMode } from '../hooks/useQuestionComposer';

export const submitQuestionAnswer = async (
  onAnswer: QuestionAnswerHandler,
  request: QuestionRequest,
  answers: QuestionAnswers | null,
  onSuccess: () => void,
): Promise<boolean> => {
  const ok = await onAnswer(request, answers);
  if (ok === true) onSuccess();
  return ok;
};

const QuestionRow = ({
  request,
  followups,
  onAnswer,
  onOpenSource,
  onAnswerConflict,
  onSelectQuestion,
  onMutationSuccess,
  isSelected,
  answerModeOpen,
  hostLabel,
}: {
  request: QuestionRequest;
  followups: QuestionRequest[];
  hostLabel: string;
  onAnswer: QuestionAnswerHandler;
  onOpenSource?: (request: QuestionRequest) => void;
  onAnswerConflict?: () => void;
  onSelectQuestion?: (request: QuestionRequest, mode?: QuestionOpenMode) => void;
  onMutationSuccess?: (action: 'answer' | 'context' | 'withdraw', key: string) => void;
  isSelected?: boolean;
  answerModeOpen?: boolean;
}) => {
  const {
    draft,
    busy,
    copied,
    picked,
    pending,
    sentAnswer,
    failure,
    updateDraft,
    act,
    unlock,
    copyAnswer,
  } = useQuestionMutation({
    request,
    followups,
    hostLabel,
    onAnswer,
    onMutationSuccess,
    onAnswerConflict,
  });
  const [contextExpanded, setContextExpanded] = React.useState(false);
  const id = React.useId();

  const hasExtraContext = Boolean(
    request.context?.trim() || request.decision?.trim() || request.recommendation?.trim()
  );
  const draftSummary = formatQuestionAnswerForRequest(request, picked, draft.text);
  const copyableAnswer = !pending ? sentAnswer || draft.submitted || draftSummary : '';
  const activeSelection = Boolean(isSelected && answerModeOpen);
  const sourceLabel = questionSourceTitle(request);
  const isDismissed = request.status === 'withdrawn';

  const handlePrimaryClick = () => {
    if (onOpenSource) {
      onOpenSource(request);
      return;
    }
    onSelectQuestion?.(request, pending ? 'answer' : 'view');
  };

  const handleUnlock = () => {
    const unlocked = unlock();
    if (draft.mutation?.action !== 'withdraw' && onSelectQuestion) {
      onSelectQuestion(request, unlocked?.adding ? 'context' : 'answer');
    }
  };

  const handleAddContext = () => {
    if (onSelectQuestion) {
      onSelectQuestion(request, 'context');
      return;
    }
    updateDraft({ text: '', accepted: sentAnswer, adding: true });
  };

  return (
    <article
      aria-labelledby={id}
      aria-current={activeSelection ? 'true' : undefined}
      className={cn(
        'space-y-1.5 border-b border-border/50 px-2 py-2 last:border-0 hover:bg-muted/30',
        activeSelection && 'rounded-md bg-highlight/5'
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <span
          role="button"
          tabIndex={0}
          onClick={handlePrimaryClick}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              handlePrimaryClick();
            }
          }}
          className="group flex min-w-0 flex-1 cursor-pointer items-start gap-2 text-left"
        >
          <span
            aria-hidden="true"
            className={cn(
              'mt-1.5 size-2 flex-none rounded-full',
              pending
                ? 'bg-amber-500'
                : isDismissed
                  ? 'bg-muted-foreground/40'
                  : 'bg-emerald-500'
            )}
          />
          <span className="min-w-0 flex-1">
            <span
              id={id}
              className="line-clamp-2 block text-[13px] font-medium text-foreground group-hover:underline"
            >
              {request.questions.map((item) => item.question).join('\n')}
            </span>
            <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
              <span className="truncate rounded bg-muted/60 px-1.5 py-0.5">{sourceLabel}</span>
              {!pending ? (
                <span role="status">
                  {questionStatusLabel(
                    draft.accepted && request.status === 'pending'
                      ? { ...request, status: 'answered' }
                      : request
                  )}
                </span>
              ) : null}
            </span>
          </span>
        </span>

        <div className="flex flex-none items-center gap-1">
          {pending && !draft.mutation ? (
            <>
              <Button
                type="button"
                size="xs"
                variant={activeSelection ? 'secondary' : 'outline'}
                aria-pressed={activeSelection ? true : undefined}
                onClick={() => (onSelectQuestion ? onSelectQuestion(request, 'answer') : handlePrimaryClick())}
              >
                {activeSelection ? 'Answering' : 'Answer'}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => void act('withdraw')}
              >
                Dismiss
              </Button>
            </>
          ) : null}
          {!pending && request.status === 'answered' && !draft.mutation ? (
            <>
              {onOpenSource ? (
                <Button type="button" size="xs" variant="ghost" onClick={() => onOpenSource(request)}>
                  Go to chat
                </Button>
              ) : null}
              {followups.length < 100 && (!draft.adding || !activeSelection) ? (
                <Button type="button" size="xs" variant="ghost" onClick={handleAddContext}>
                  Add more context
                </Button>
              ) : null}
              {copyableAnswer ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => void copyAnswer(copyableAnswer)}
                >
                  {copied ? 'Copied' : 'Copy answer'}
                </Button>
              ) : null}
            </>
          ) : null}
          {!pending && request.status !== 'answered' && !draft.mutation && copyableAnswer ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => void copyAnswer(copyableAnswer)}
            >
              {copied ? 'Copied' : 'Copy answer'}
            </Button>
          ) : null}
        </div>
      </div>

      {pending ? (
        draft.mutation && !draft.failed ? (
          <p className="pl-4 text-xs text-muted-foreground" role="status">
            {draft.mutation.action === 'withdraw' ? 'Dismissing question…' : 'Sending answer…'}
          </p>
        ) : draftSummary && !draft.failed ? (
          <p className="line-clamp-1 pl-4 text-xs text-muted-foreground">
            Answer draft saved: {draftSummary}
          </p>
        ) : null
      ) : (
        <div className="space-y-1 pl-4">
          {request.delivery?.holdReason ? (
            <p className="text-xs text-muted-foreground">{request.delivery.holdReason}</p>
          ) : null}
          {sentAnswer ? <p className="text-xs whitespace-pre-wrap text-foreground">Your answer: {sentAnswer}</p> : null}
          {followups.length ? (
            <ol aria-label="Additional context" className="space-y-1 border-l border-border pl-2.5">
              {followups.map((item) => (
                <li key={questionKey(item)}>
                  <p className="text-xs whitespace-pre-wrap">{item.receipt?.answer ?? item.answer}</p>
                  <p className="text-[11px] text-muted-foreground">{questionStatusLabel(item)}</p>
                  {item.delivery?.holdReason ? (
                    <p className="text-[11px] text-muted-foreground">{item.delivery.holdReason}</p>
                  ) : null}
                </li>
              ))}
            </ol>
          ) : null}
          {request.status === 'answered' && followups.length >= 100 ? (
            <p className="text-xs text-muted-foreground">
              This question has 100 additional messages. Open its source chat to continue.
            </p>
          ) : null}
        </div>
      )}

      {failure ? (
        <div className="space-y-1.5 pl-4">
          <p role="alert" className="text-xs text-destructive">
            {failure.message}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {failure.retryAction ? (
              <Button
                type="button"
                size="xs"
                disabled={busy}
                onClick={() => {
                  if (failure.retryAction) void act(failure.retryAction);
                }}
              >
                Retry
              </Button>
            ) : null}
            <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={handleUnlock}>
              {failure.unlockLabel}
            </Button>
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-3 pl-4 text-[11px] text-muted-foreground">
        {hasExtraContext ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            aria-expanded={contextExpanded}
            onClick={() => setContextExpanded((open) => !open)}
            className="h-5 px-1 text-[11px] text-muted-foreground"
          >
            {contextExpanded ? 'Less context' : 'More context'}
          </Button>
        ) : null}
        <details className="text-[11px] text-muted-foreground">
          <summary className="cursor-pointer hover:text-foreground">Source and delivery history</summary>
          <div className="space-y-1 pt-1.5">
            {request.ancestry?.map((item) => (
              <p key={item.conversationId}>{item.title || 'Conversation ' + item.conversationId}</p>
            ))}
            {request.source ? <p className="whitespace-pre-wrap">Source: {request.source}</p> : null}
            {!questionSourceMessage(request) ? (
              <p>Kiln has no saved link to this question’s original message.</p>
            ) : null}
            {request.origin?.taskKey ? <p>Assignment: {request.origin.taskKey}</p> : null}
            {request.receipt ? <p>Sent: {new Date(request.receipt.at).toLocaleString()}</p> : null}
            {request.delivery?.admittedAt ? (
              <p>Accepted for delivery: {new Date(request.delivery.admittedAt).toLocaleString()}</p>
            ) : null}
          </div>
        </details>
      </div>

      {hasExtraContext && contextExpanded ? (
        <div className="space-y-1 border-l border-border/60 pl-3 ml-4 text-xs text-muted-foreground">
          {request.context ? (
            <p className="whitespace-pre-wrap">{request.context}</p>
          ) : null}
          {request.decision ? <p>Decision: {request.decision}</p> : null}
          {request.recommendation ? (
            <p className="whitespace-pre-wrap">
              <span className="font-medium text-foreground">Recommendation: </span>
              {request.recommendation}
            </p>
          ) : null}
        </div>
      ) : null}
    </article>
  );
};

/**
 * Compact Questions tray above the composer: clicking a row jumps to the source chat
 * so the user can read context and answer inline; Dismiss and Copy remain one click away.
 */
function QuestionsShelf({
  requests,
  sessionId,
  onAnswer,
  onOpenSource,
  onSelectQuestion,
  onMutationSuccess,
  activeKey = null,
  answerModeOpen = false,
  historyOpen: controlledHistoryOpen,
  onHistoryOpenChange,
  hostLabel = 'Kiln',
}: {
  requests: QuestionRequest[];
  sessionId: string;
  hostLabel?: string;
  onAnswer: QuestionAnswerHandler;
  onOpenSource?: (request: QuestionRequest) => void;
  onSelectQuestion?: (request: QuestionRequest, mode?: QuestionOpenMode) => void;
  onMutationSuccess?: (action: 'answer' | 'context' | 'withdraw', key: string) => void;
  activeKey?: string | null;
  answerModeOpen?: boolean;
  historyOpen?: boolean;
  onHistoryOpenChange?: (open: boolean) => void;
}) {
  const [limit, setLimit] = React.useState(20);
  const [internalHistoryOpen, setInternalHistoryOpen] = React.useState(false);
  const historyOpen = controlledHistoryOpen ?? internalHistoryOpen;
  const setHistoryOpen = onHistoryOpenChange ?? setInternalHistoryOpen;
  const revealHistory = React.useCallback(() => setHistoryOpen(true), [setHistoryOpen]);
  const roots = React.useMemo(() => requests.filter((request) => !request.replyTo), [requests]);
  const active = React.useMemo(
    () => roots.filter((request) => !request.status || request.status === 'pending'),
    [roots]
  );
  const history = React.useMemo(
    () =>
      roots
        .filter((request) => request.status && request.status !== 'pending')
        .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)),
    [roots]
  );
  const answer = React.useCallback<QuestionAnswerHandler>(
    (request, answers) => submitQuestionAnswer(onAnswer, request, answers, revealHistory),
    [onAnswer, revealHistory]
  );
  const render = (rows: QuestionRequest[], inHistory = false) => {
    const groups = new Map<string, QuestionRequest[]>();
    rows.forEach((request) => {
      const name = questionSupervisor(request, sessionId);
      groups.set(name, [...(groups.get(name) ?? []), request]);
    });
    return [...groups].map(([name, grouped]) => (
      <section key={name} aria-label={name}>
        <h3 className="px-2 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          {name}
        </h3>
        {grouped.map((request) => {
          const key = questionKey(request);
          return (
            <QuestionRow
              key={key}
              request={request}
              followups={questionFollowups(request, requests)}
              hostLabel={hostLabel}
              onAnswer={answer}
              onAnswerConflict={inHistory ? revealHistory : undefined}
              onSelectQuestion={onSelectQuestion}
              onMutationSuccess={onMutationSuccess}
              isSelected={activeKey === key}
              answerModeOpen={answerModeOpen}
              onOpenSource={onOpenSource}
            />
          );
        })}
      </section>
    ));
  };
  return (
    <div className="max-h-[min(18rem,32dvh)] overflow-y-auto px-1" aria-label="Questions">
      {active.length === 0 ? (
        <p className="px-2 py-2 text-xs text-muted-foreground">No open questions.</p>
      ) : null}
      {render(active)}
      {history.length ? (
        <details
          open={historyOpen}
          onToggle={(event) => setHistoryOpen(event.currentTarget.open)}
          className="px-1"
        >
          <summary className="cursor-pointer px-1 py-1.5 text-xs text-muted-foreground hover:text-foreground">
            Answered and closed ({history.length})
          </summary>
          {render(history.slice(0, limit), true)}
          {history.length > limit ? (
            <Button size="sm" variant="ghost" onClick={() => setLimit((value) => value + 20)}>
              Show 20 more questions
            </Button>
          ) : null}
        </details>
      ) : null}
    </div>
  );
}

export default React.memo(QuestionsShelf);
