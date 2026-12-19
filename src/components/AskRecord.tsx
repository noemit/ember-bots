import * as React from 'react';
import { MessageCircleQuestion } from 'lucide-react';
import type { ToolCall } from '../types';
import { cn } from '@/lib/utils';
import { Button } from './ui/button';
import Linkify from './Linkify';
import { QuestionLinkContext, type InlineQuestionBinding } from './questionLinkContext';
import { useQuestionMutation } from '../hooks/useQuestionMutation';
import {
  allowsFreeTextQuestionNote,
  allowsMultipleQuestionChoices,
  formatQuestionAnswerForRequest,
  questionOptions,
  questionStatusLabel,
} from '../lib/asyncQuestions';
import { questionKey } from '../lib/threadQuestions';

/** A successful create records delivery to Questions, not the question's current status. */
const questionReceiptId = (call: ToolCall): string | null => {
  if (call.input?.action !== 'create' || call.status !== 'completed' || call.error || !call.output) return null;
  try {
    const receipt = JSON.parse(call.output);
    return receipt?.created === true && typeof receipt.conversationId === 'string' && typeof receipt.key === 'string'
      ? `${receipt.conversationId}:${receipt.key}`
      : null;
  } catch {
    return null;
  }
};

const InlineAskCard = ({ binding }: { binding: InlineQuestionBinding }) => {
  const { request, followups, hostLabel, onAnswer, onMutationSuccess } = binding;
  const {
    draft,
    busy,
    copied,
    optionLabels,
    picked,
    pending,
    sentAnswer,
    isSending,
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
  });

  const [addingContext, setAddingContext] = React.useState(false);
  const options = questionOptions(request);
  const multiple = allowsMultipleQuestionChoices(request);
  const allowsNote = allowsFreeTextQuestionNote(request);
  const questionText = request.questions.map((item) => item.question).join('\n');
  const hasDetails = Boolean(
    request.context?.trim() || request.decision?.trim() || request.recommendation?.trim()
  );
  const canSend = Boolean(
    formatQuestionAnswerForRequest(request, picked, draft.text).trim()
  );
  const isDismissed = request.status === 'withdrawn';
  const statusBadge = pending
    ? null
    : isDismissed
      ? 'Dismissed'
      : request.status === 'answered' || draft.accepted
        ? 'Answered'
        : questionStatusLabel(request);

  const toggleOption = (label: string) => {
    if (isSending || !pending) return;
    if (multiple) {
      const nextPicked = picked.includes(label)
        ? picked.filter((item) => item !== label)
        : [...picked, label];
      updateDraft({ ...draft, picked: nextPicked });
      return;
    }
    const nextPicked = picked[0] === label ? [] : [label];
    updateDraft({ ...draft, picked: nextPicked });
  };

  const submitFollowup = (event: React.FormEvent) => {
    event.preventDefault();
    if (!draft.text.trim() || isSending) return;
    updateDraft({ ...draft, adding: true, accepted: sentAnswer });
    void act('context').then(() => setAddingContext(false));
  };

  return (
    <div
      className={cn(
        'flex max-w-[85%] flex-col gap-2 self-start rounded-lg border px-3.5 py-3 text-[13px]',
        pending
          ? 'border-highlight/40 bg-highlight/[0.04]'
          : 'border-border/80 bg-card/50'
      )}
    >
      <div className="flex items-center justify-between gap-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <MessageCircleQuestion className="size-3.5 flex-none text-highlight" />
          <span>Question</span>
        </span>
        {statusBadge ? (
          <span className="rounded-full border border-border/70 px-2 py-0.5 text-[10.5px] font-normal normal-case tracking-normal text-muted-foreground">
            {statusBadge}
          </span>
        ) : null}
      </div>

      <p className="text-[13.5px] font-medium whitespace-pre-wrap text-foreground">
        <Linkify text={questionText} />
      </p>

      {hasDetails ? (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer select-none hover:text-foreground">Details</summary>
          <div className="mt-1.5 space-y-1 border-l border-border/70 pl-2.5">
            {request.context?.trim() ? (
              <p className="whitespace-pre-wrap">{request.context.trim()}</p>
            ) : null}
            {request.decision?.trim() ? (
              <p>
                <span className="font-medium text-foreground">Decision: </span>
                {request.decision.trim()}
              </p>
            ) : null}
            {request.recommendation?.trim() ? (
              <p className="whitespace-pre-wrap">
                <span className="font-medium text-foreground">Recommendation: </span>
                {request.recommendation.trim()}
              </p>
            ) : null}
          </div>
        </details>
      ) : null}

      {pending ? (
        <>
          {optionLabels.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {options.map((option) => {
                const selected = picked.includes(option.label);
                return (
                  <button
                    key={option.label}
                    type="button"
                    disabled={isSending}
                    aria-pressed={selected}
                    title={option.description}
                    onClick={() => toggleOption(option.label)}
                    className={cn(
                      'rounded-full border px-2.5 py-1 text-xs transition-colors',
                      selected
                        ? 'border-highlight bg-highlight/15 font-medium text-foreground'
                        : 'border-border bg-background/60 text-muted-foreground hover:border-foreground/30 hover:text-foreground'
                    )}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          ) : null}

          {!draft.mutation ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (canSend && !isSending) void act('answer');
              }}
              className="flex flex-wrap items-center gap-1.5 pt-0.5"
            >
              {allowsNote ? (
                <input
                  type="text"
                  value={draft.text}
                  disabled={isSending}
                  onChange={(event) => updateDraft({ ...draft, text: event.target.value })}
                  placeholder={optionLabels.length ? 'Add a note or custom reply…' : 'Type your answer…'}
                  aria-label="Reply to question"
                  className="h-7 min-w-[12rem] flex-1 rounded-md border border-border bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:border-highlight focus:outline-none"
                />
              ) : null}
              <Button type="submit" size="xs" disabled={!canSend || isSending}>
                Send
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={isSending}
                onClick={() => void act('withdraw')}
              >
                Dismiss
              </Button>
            </form>
          ) : !draft.failed ? (
            <p className="text-xs text-muted-foreground" role="status">
              {draft.mutation.action === 'withdraw' ? 'Dismissing…' : 'Sending answer…'}
            </p>
          ) : null}
        </>
      ) : (
        <div className="space-y-1.5">
          {sentAnswer ? (
            <p className="text-xs text-muted-foreground">
              You answered:{' '}
              <span className="font-medium text-foreground">
                <Linkify text={sentAnswer} />
              </span>
            </p>
          ) : isDismissed ? (
            <p className="text-xs text-muted-foreground">Dismissed</p>
          ) : null}

          {followups.length > 0 ? (
            <ol aria-label="Additional context" className="space-y-1 border-l border-border pl-2.5 text-xs">
              {followups.map((item) => (
                <li key={questionKey(item)} className="text-muted-foreground">
                  <span className="text-foreground">{item.receipt?.answer ?? item.answer}</span>
                </li>
              ))}
            </ol>
          ) : null}

          {request.status === 'answered' && !draft.mutation ? (
            addingContext ? (
              <form onSubmit={submitFollowup} className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <input
                  type="text"
                  value={draft.text}
                  disabled={isSending}
                  onChange={(event) => updateDraft({ ...draft, adding: true, accepted: sentAnswer, text: event.target.value })}
                  placeholder="Add more context…"
                  aria-label="Add more context"
                  className="h-7 min-w-[12rem] flex-1 rounded-md border border-border bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:border-highlight focus:outline-none"
                />
                <Button type="submit" size="xs" disabled={!draft.text.trim() || isSending}>
                  Send
                </Button>
                <Button type="button" size="xs" variant="ghost" onClick={() => setAddingContext(false)}>
                  Cancel
                </Button>
              </form>
            ) : (
              <div className="flex flex-wrap items-center gap-1.5">
                {followups.length < 100 ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      updateDraft({ text: '', accepted: sentAnswer, adding: true });
                      setAddingContext(true);
                    }}
                  >
                    Add context
                  </Button>
                ) : null}
                {sentAnswer ? (
                  <Button type="button" size="xs" variant="ghost" onClick={() => void copyAnswer(sentAnswer)}>
                    {copied ? 'Copied' : 'Copy'}
                  </Button>
                ) : null}
              </div>
            )
          ) : null}
        </div>
      )}

      {failure ? (
        <div className="space-y-1.5 pt-0.5">
          <p role="alert" className="text-xs text-destructive">
            {failure.message}
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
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
            <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => unlock()}>
              {failure.unlockLabel}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
};

/** Durable question record; unanswered blocking asks are owned by the interactive QuestionCard. */
const AskRecord = ({ call }: { call: ToolCall }) => {
  const links = React.useContext(QuestionLinkContext);
  const receiptId = questionReceiptId(call);
  const binding = receiptId ? links?.(receiptId) : undefined;
  if (binding) {
    return <InlineAskCard binding={binding} />;
  }

  const input = call.input ?? {};
  const question = typeof input.question === 'string' ? input.question : '';
  const detail = call.output?.trim() || call.error?.trim() || '';
  if (!question || !detail) return null;
  const options = Array.isArray(input.options)
    ? (input.options as unknown[]).filter((option): option is string => typeof option === 'string')
    : [];
  const legacy = input.action === undefined;
  const answered = legacy ? /^The user answered:\s*([\s\S]+)$/.exec(detail) : null;
  const answer = answered?.[1]?.trim() || null;
  const dismissed = legacy && !answer && /dismiss/i.test(detail);
  return (
    <div className="flex max-w-[85%] flex-col gap-1.5 self-start rounded-lg border border-highlight/30 bg-highlight/[0.04] px-3.5 py-2.5 text-[12.5px]">
      <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
        <MessageCircleQuestion className="size-3.5 flex-none text-highlight" />
        <span>The bot asked</span>
      </div>
      <p className="whitespace-pre-wrap">
        <Linkify text={question} />
      </p>
      {!receiptId && options.length ? (
        <div className="flex flex-wrap gap-1">
          {options.map((option) => (
            <span
              key={option}
              className={cn(
                'rounded-full border px-2 py-0.5 text-[11.5px]',
                answer === option
                  ? 'border-highlight/60 bg-highlight/10 font-medium text-foreground'
                  : 'border-border text-muted-foreground'
              )}
            >
              {option}
            </span>
          ))}
        </div>
      ) : null}
      <p className="text-[11.5px] text-muted-foreground">
        {answer ? (
          <>
            You answered:{' '}
            <span className="font-medium text-foreground">
              <Linkify text={answer} />
            </span>
          </>
        ) : receiptId ? (
          'The bot sent this question to Questions.'
        ) : dismissed ? (
          'You dismissed this question.'
        ) : call.status === 'interrupted' ? (
          'The question was interrupted.'
        ) : (
          detail.slice(0, 200)
        )}
      </p>
    </div>
  );
};

export default AskRecord;
