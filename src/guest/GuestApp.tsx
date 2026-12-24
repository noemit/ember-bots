import * as React from 'react';
import {
  ArrowUp,
  CircleAlert,
  Loader2,
  Lock,
  PauseCircle,
  ShieldCheck,
  WifiOff,
} from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { AutoResizeTextarea } from '@/components/ui/auto-resize-textarea';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import Blob from '../blob/Blob';
import { seedIdentity } from '../blob/seed';
import ImageViewer from '../components/ImageViewer';
import { ImageViewerContext, type ImageViewerApi } from '../components/imageViewerContext';
import { GuestLinkContext } from '../components/guestLinkContext';
import Transcript from '../components/Transcript';
import ViewMenu from '../components/ViewMenu';
import type { ViewerImage } from '../lib/gallery';
import { appendPrefillPrompt } from '../lib/guestLinks';
import { piEntriesToMessages, type PiEntry, type PiLive } from '../lib/piMapping';
import { randomId } from '../lib/randomId';
import type {
  AvatarIdentity,
  BallMood,
  BallState,
  BlobStyle,
  ChatMessage,
  QuestionAnswers,
  QuestionRequest,
  ViewSettings,
  ViewSettingsPatch,
} from '../types';
import {
  GuestShareClient,
  GuestShareError,
  readShareBootstrap,
  type GuestSessionMeta,
} from './guestBridge';

const DEFAULT_GUEST_VIEW: ViewSettings = {
  reasoningDisplay: 'collapsed',
  hideToolCalls: false,
  showQuestions: true,
  expandToolCalls: false,
  toolDisplay: 'list',
  showMessageDetails: false,
  showActivityRail: false,
  compactSpacing: false,
  compactRail: false,
  autoFollow: true,
  splitView: false,
};

const VALID_BLOB_STYLES = new Set<BlobStyle>(['buddy', 'crystal', 'mosaic', 'lava', 'scribble']);

const modeBadgeText = (mode: GuestSessionMeta['mode']): string => {
  if (mode === 'chat-only') return 'Chat only';
  if (mode === 'owner-approved') return 'Owner approves tools';
  return 'Live session';
};

export default function GuestApp() {
  const bootstrap = React.useMemo(() => readShareBootstrap(), []);
  const clientRef = React.useRef<GuestShareClient | null>(null);

  const [guestName, setGuestName] = React.useState('');
  const [joinCode, setJoinCode] = React.useState('');
  const [needsJoinCode, setNeedsJoinCode] = React.useState(false);
  const [joining, setJoining] = React.useState(false);
  const [joinError, setJoinError] = React.useState<string | null>(null);

  const [session, setSession] = React.useState<GuestSessionMeta | null>(null);
  const [messages, setMessages] = React.useState<ChatMessage[]>([]);
  const [messagesStatus, setMessagesStatus] = React.useState<'loading' | 'error' | 'ready'>('loading');
  const [draft, setDraft] = React.useState('');
  const [sending, setSending] = React.useState(false);
  const [sendError, setSendError] = React.useState<string | null>(null);
  const [hostOfflineNotice, setHostOfflineNotice] = React.useState<string | null>(null);
  const [endedNotice, setEndedNotice] = React.useState<string | null>(null);
  const [view, setView] = React.useState<ViewSettings>(DEFAULT_GUEST_VIEW);

  const [viewer, setViewer] = React.useState<{ images: ViewerImage[]; index: number } | null>(null);
  const composerRef = React.useRef<HTMLTextAreaElement | null>(null);

  React.useEffect(() => {
    if ('error' in bootstrap) return;
    const client = new GuestShareClient(bootstrap.shareId, bootstrap.roomKey);
    clientRef.current = client;
    return () => {
      client.dispose();
      clientRef.current = null;
    };
  }, [bootstrap]);

  const refreshMessages = React.useCallback(async () => {
    const client = clientRef.current;
    if (!client) return;
    try {
      const payload = await client.getMessages(200);
      setSession(payload.session);
      const live: PiLive | undefined = payload.docs?.['pi.live'];
      const mapped = piEntriesToMessages(payload.entries as PiEntry[], live, { authoritative: true });
      setMessages(mapped);
      setMessagesStatus('ready');
      setHostOfflineNotice(null);
    } catch (error) {
      if (error instanceof GuestShareError) {
        if (error.status === 410 || error.code === 'share-ended') {
          setEndedNotice(error.message);
          return;
        }
        if (error.status === 503 || error.code === 'host-offline') {
          setHostOfflineNotice(error.message);
          return;
        }
      }
      setMessagesStatus((prev) => (prev === 'ready' ? 'ready' : 'error'));
    }
  }, []);

  const activeShareId = session?.shareId ?? null;

  // Subscribe to E2EE SSE stream once joined + keep a gentle fallback poll.
  React.useEffect(() => {
    if (!activeShareId || endedNotice) return;
    const client = clientRef.current;
    if (!client) return;

    let refreshTimer: number | null = null;
    const scheduleRefresh = () => {
      if (refreshTimer !== null) return;
      refreshTimer = window.setTimeout(() => {
        refreshTimer = null;
        void refreshMessages();
      }, 150);
    };

    const unsub = client.subscribeEvents((event) => {
      if (event.type === 'share_ended') {
        setEndedNotice(event.reason);
        return;
      }
      if (event.type === 'host_offline') {
        setHostOfflineNotice(event.reason);
        return;
      }
      if (event.type === 'connected') {
        setHostOfflineNotice(null);
        setSession((prev) =>
          prev
            ? {
                ...prev,
                paused: event.paused,
                mode: event.mode,
                maxPrompts: event.maxPrompts,
                promptsUsed: event.promptsUsed,
                remainingPrompts: event.remainingPrompts,
              }
            : prev
        );
        scheduleRefresh();
        return;
      }
      if (event.type === 'share_status') {
        setSession((prev) =>
          prev
            ? {
                ...prev,
                paused: event.paused,
                mode: event.mode,
                maxPrompts: event.maxPrompts,
                promptsUsed: event.promptsUsed,
                remainingPrompts: event.remainingPrompts,
                allowDocPreview: event.allowDocPreview,
              }
            : prev
        );
        return;
      }
      if (event.type === 'kiln_hint') {
        scheduleRefresh();
      }
    });

    const poll = window.setInterval(() => {
      void refreshMessages();
    }, 6_000);

    return () => {
      unsub();
      window.clearInterval(poll);
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
    };
  }, [activeShareId, endedNotice, refreshMessages]);

  const handleJoin = async (event: React.FormEvent) => {
    event.preventDefault();
    const client = clientRef.current;
    if (!client || joining) return;
    const trimmedName = guestName.trim();
    if (!trimmedName) {
      setJoinError('Enter your name so the session owner knows who is prompting.');
      return;
    }
    setJoining(true);
    setJoinError(null);
    try {
      const joined = await client.join(trimmedName, joinCode);
      setSession(joined);
      setMessagesStatus('loading');
      await refreshMessages();
    } catch (error) {
      if (error instanceof GuestShareError) {
        if (error.code === 'join_code_required' || error.code === 'invalid_join_code') {
          setNeedsJoinCode(true);
        }
        if (error.status === 410 || error.code === 'share-ended') {
          setEndedNotice(error.message);
          return;
        }
        setJoinError(error.message);
      } else {
        setJoinError('Could not connect to the shared session. Check the link and try again.');
      }
    } finally {
      setJoining(false);
    }
  };

  const prefillPrompt = React.useCallback((addition: string) => {
    setDraft((prev) => appendPrefillPrompt(prev, addition));
    setSendError(null);
    window.requestAnimationFrame(() => {
      const input = composerRef.current;
      if (!input) return;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });
  }, []);

  const guestLinkApi = React.useMemo(() => ({ prefillPrompt }), [prefillPrompt]);

  const viewerApi = React.useMemo<ImageViewerApi>(
    () => ({
      open: (images, index) => setViewer({ images, index }),
      openOne: (image) => setViewer({ images: [image], index: 0 }),
    }),
    []
  );

  const handleViewChange = React.useCallback((patch: ViewSettingsPatch) => {
    setView((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleSend = async (event?: React.FormEvent) => {
    event?.preventDefault();
    const client = clientRef.current;
    if (!client || !session || sending || endedNotice || hostOfflineNotice) return;
    const text = draft.trim();
    if (!text) return;
    if (session.paused) {
      setSendError('The session owner paused new prompts for now.');
      return;
    }
    if (session.remainingPrompts !== null && session.remainingPrompts <= 0) {
      setSendError('This shared session reached its prompt limit. Ask the owner to add more prompts.');
      return;
    }

    setSending(true);
    setSendError(null);
    const requestId = `guest:${randomId()}`;
    try {
      const result = await client.submitPrompt(text, requestId);
      setDraft('');
      setSession((prev) =>
        prev
          ? {
              ...prev,
              busy: true,
              promptsUsed: result.promptsUsed,
              maxPrompts: result.maxPrompts,
              remainingPrompts: result.remainingPrompts,
            }
          : prev
      );
      void refreshMessages();
    } catch (error) {
      if (error instanceof GuestShareError) {
        if (error.status === 410 || error.code === 'share-ended') {
          setEndedNotice(error.message);
          return;
        }
        setSendError(error.message);
      } else {
        setSendError('Could not deliver your prompt. Try sending it again.');
      }
    } finally {
      setSending(false);
    }
  };

  const handleQuestionReply = React.useCallback(
    async (request: QuestionRequest, answers: QuestionAnswers | null): Promise<boolean> => {
      const client = clientRef.current;
      if (!client || !answers) return false;
      try {
        await client.replyQuestion(request.id, answers);
        void refreshMessages();
        return true;
      } catch {
        return false;
      }
    },
    [refreshMessages]
  );

  // Invalid / missing encryption key link screen
  if ('error' in bootstrap) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-background p-6 text-foreground">
        <div className="w-full max-w-md rounded-xl border bg-card p-6 shadow-sm">
          <div className="mb-3 flex items-center gap-2 text-sm font-medium">
            <CircleAlert className="size-4 text-destructive" aria-hidden="true" />
            <span>Invalid share link</span>
          </div>
          <p className="text-sm text-muted-foreground">{bootstrap.error}</p>
        </div>
      </div>
    );
  }

  // Ended session screen (when not yet joined, or shown cleanly above transcript)
  if (!session && endedNotice) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-background p-6 text-foreground">
        <div className="w-full max-w-md rounded-xl border bg-card p-6 shadow-sm">
          <div className="mb-2 flex items-center gap-2 text-base font-medium">
            <Lock className="size-4 text-muted-foreground" aria-hidden="true" />
            <span>Shared session ended</span>
          </div>
          <p className="text-sm text-muted-foreground">{endedNotice}</p>
        </div>
      </div>
    );
  }

  // Pre-join card
  if (!session) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-background p-6 text-foreground">
        <form
          onSubmit={(event) => void handleJoin(event)}
          className="w-full max-w-md space-y-5 rounded-xl border bg-card p-6 shadow-sm"
        >
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
              <ShieldCheck className="size-3.5 text-emerald-500" aria-hidden="true" />
              <span>End-to-end encrypted Ember session</span>
            </div>
            <h1 className="text-lg font-semibold tracking-tight">Join shared session</h1>
            <p className="text-sm text-muted-foreground">
              Enter your name to view the live conversation and send prompts while the host computer stays online.
            </p>
          </div>

          <div className="space-y-3">
            <div className="space-y-1.5">
              <label htmlFor="guest-name" className="text-xs font-medium text-foreground">
                Your name
              </label>
              <Input
                id="guest-name"
                autoFocus
                placeholder="e.g. Alex"
                maxLength={48}
                value={guestName}
                onChange={(event) => setGuestName(event.target.value)}
                disabled={joining}
              />
            </div>

            {needsJoinCode || joinCode ? (
              <div className="space-y-1.5">
                <label htmlFor="guest-code" className="text-xs font-medium text-foreground">
                  Join code
                </label>
                <Input
                  id="guest-code"
                  placeholder="Enter code from the session owner"
                  maxLength={32}
                  value={joinCode}
                  onChange={(event) => setJoinCode(event.target.value)}
                  disabled={joining}
                />
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setNeedsJoinCode(true)}
                className="cursor-pointer text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
              >
                Have a join code?
              </button>
            )}
          </div>

          {joinError ? (
            <Alert variant="destructive">
              <CircleAlert className="size-4" aria-hidden="true" />
              <AlertDescription>{joinError}</AlertDescription>
            </Alert>
          ) : null}

          <Button type="submit" className="w-full" disabled={joining || !guestName.trim()}>
            {joining ? (
              <>
                <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
                Connecting…
              </>
            ) : (
              'Join session'
            )}
          </Button>
        </form>
      </div>
    );
  }

  // Active shared session view
  const botSeed = session.botIdentity?.shapeSeed || session.shareId;
  const fallbackIdentity = seedIdentity(botSeed);
  const botIdentity: AvatarIdentity = {
    ...fallbackIdentity,
    ...(typeof session.botIdentity?.colorIndex === 'number'
      ? { colorIndex: session.botIdentity.colorIndex }
      : {}),
    shapeSeed: botSeed,
  };
  const blobStyle: BlobStyle =
    session.botIdentity?.blobStyle && VALID_BLOB_STYLES.has(session.botIdentity.blobStyle as BlobStyle)
      ? (session.botIdentity.blobStyle as BlobStyle)
      : 'buddy';

  const ballState: BallState = session.needsOwnerApproval
    ? 'needs-input'
    : session.busy || session.compacting
      ? 'active'
      : 'idle';
  const botMood: BallMood = session.needsOwnerApproval
    ? 'input'
    : session.busy || session.compacting
      ? 'busy'
      : 'idle';

  const mappedQuestions: QuestionRequest[] = (session.pendingQuestions ?? []).map((item) => ({
    id: item.key,
    sessionId: session.shareId,
    instanceId: 'guest',
    questions: item.questions ?? [],
  }));

  const limitReached = session.remainingPrompts !== null && session.remainingPrompts <= 0;
  const composerDisabled = Boolean(endedNotice || hostOfflineNotice || session.paused || limitReached || sending);

  return (
    <ImageViewerContext.Provider value={viewerApi}>
      <GuestLinkContext.Provider value={guestLinkApi}>
        <div className="flex h-dvh flex-col bg-background text-foreground">
          <header className="flex min-h-12 flex-none flex-wrap items-center gap-x-2.5 gap-y-1 border-b bg-muted/20 px-3 py-1.5 sm:px-5">
            <span className="flex-none" aria-hidden="true">
              <Blob seed={botSeed} identity={botIdentity} style={blobStyle} mood={botMood} size={22} />
            </span>
            <span className="min-w-[6rem] flex-1 truncate text-[14px] font-medium" title={session.title}>
              {session.title}
            </span>
            <Badge variant="secondary" className="gap-1 font-normal text-muted-foreground">
              <ShieldCheck className="size-3 text-emerald-500" aria-hidden="true" />
              E2EE
            </Badge>
            <Badge variant="secondary" className="hidden font-normal text-muted-foreground sm:inline-flex">
              {modeBadgeText(session.mode)}
            </Badge>
            <Badge
              variant="secondary"
              className="font-normal text-muted-foreground"
              title={
                session.maxPrompts === null
                  ? 'Unlimited prompts enabled by the session owner'
                  : `${session.promptsUsed} of ${session.maxPrompts} guest prompts used`
              }
            >
              {session.maxPrompts === null
                ? 'Unlimited prompts'
                : `${session.remainingPrompts ?? 0} of ${session.maxPrompts} left`}
            </Badge>
            <ViewMenu view={view} onChange={handleViewChange} />
          </header>

          {endedNotice ? (
            <div className="border-b bg-muted/40 px-4 py-2.5 text-center text-xs text-muted-foreground">
              <strong className="font-medium text-foreground">Sharing ended.</strong> {endedNotice}
            </div>
          ) : hostOfflineNotice ? (
            <div className="flex items-center justify-center gap-2 border-b bg-amber-500/10 px-4 py-2 text-xs text-amber-700 dark:text-amber-300">
              <WifiOff className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{hostOfflineNotice}</span>
            </div>
          ) : session.paused ? (
            <div className="flex items-center justify-center gap-2 border-b bg-muted/50 px-4 py-2 text-xs text-muted-foreground">
              <PauseCircle className="size-3.5 shrink-0" aria-hidden="true" />
              <span>The session owner paused new prompts for now. You can keep reading the conversation.</span>
            </div>
          ) : session.needsOwnerApproval ? (
            <div className="flex items-center justify-center gap-2 border-b bg-amber-500/10 px-4 py-2 text-xs text-amber-700 dark:text-amber-300">
              <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
              <span>Waiting for the session owner to approve a tool request on their computer…</span>
            </div>
          ) : null}

          <main className="relative flex min-h-0 flex-1 flex-col">
            <div className="mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col">
              <Transcript
                messages={messages}
                messagesStatus={messagesStatus}
                historyComplete
                permissions={[]}
                questions={mappedQuestions}
                state={ballState}
                sending={sending}
                sessionTitle={session.title}
                instanceLabel="Shared session"
                seed={session.shareId}
                hideToolCalls={view.hideToolCalls}
                reasoningDisplay={view.reasoningDisplay}
                showQuestions={view.showQuestions}
                expandToolCalls={view.expandToolCalls}
                toolDisplay={view.toolDisplay}
                showCost={false}
                showMessageDetails={view.showMessageDetails}
                showActivityRail={false}
                compactSpacing={view.compactSpacing}
                autoFollow={view.autoFollow}
                focusMessageId={null}
                focusRequest={0}
                onPermission={async () => false}
                onQuestion={handleQuestionReply}
                botSeed={botSeed}
                botIdentity={botIdentity}
                blobStyle={blobStyle}
                botMood={botMood}
              />
            </div>
          </main>

          <footer className="flex-none border-t bg-background/95 px-3 py-3 sm:px-5">
            <form
              onSubmit={(event) => void handleSend(event)}
              className="mx-auto flex w-full max-w-4xl flex-col gap-2"
            >
              {sendError ? (
                <div className="flex items-center gap-1.5 text-xs text-destructive">
                  <CircleAlert className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>{sendError}</span>
                </div>
              ) : null}
              <div className="flex items-end gap-2 rounded-xl border bg-card p-2 shadow-2xs focus-within:border-highlight/60">
                <AutoResizeTextarea
                  ref={composerRef}
                  value={draft}
                  onChange={(event) => {
                    setDraft(event.target.value);
                    if (sendError) setSendError(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.shiftKey) {
                      event.preventDefault();
                      void handleSend();
                    }
                  }}
                  disabled={composerDisabled}
                  placeholder={
                    endedNotice
                      ? 'This shared session has ended'
                      : hostOfflineNotice
                        ? 'Waiting for the host computer to come back online…'
                        : session.paused
                          ? 'New prompts are paused by the session owner'
                          : limitReached
                            ? 'Prompt limit reached — ask the session owner to add more prompts'
                            : `Message as ${session.guestName}…`
                  }
                  rows={1}
                  className="max-h-44 min-h-9 flex-1 resize-none border-0 bg-transparent px-1.5 py-1 text-sm shadow-none focus-visible:ring-0"
                />
                <Button
                  type="submit"
                  size="icon-sm"
                  disabled={composerDisabled || !draft.trim()}
                  aria-label="Send prompt"
                  className="shrink-0"
                >
                  {sending ? (
                    <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <ArrowUp className="size-4" aria-hidden="true" />
                  )}
                </Button>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-muted-foreground">
                <span>
                  Signed in as <strong className="font-medium text-foreground">{session.guestName}</strong> · Press Enter to send
                </span>
                <span>Private host links pre-fill a screenshot request into your draft without sending</span>
              </div>
            </form>
          </footer>

          {viewer ? (
            <ImageViewer
              images={viewer.images}
              index={viewer.index}
              onIndex={(next) => setViewer((prev) => (prev ? { ...prev, index: next } : null))}
              onClose={() => setViewer(null)}
            />
          ) : null}
        </div>
      </GuestLinkContext.Provider>
    </ImageViewerContext.Provider>
  );
}
