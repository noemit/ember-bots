import * as React from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  KeyRound,
  Pause,
  Play,
  Plus,
  Radio,
  Share2,
  ShieldCheck,
  StopCircle,
  Users,
} from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { copyText } from '@/lib/clipboard';
import { cn } from '@/lib/utils';
import type {
  AvatarIdentity,
  BlobStyle,
  Session,
  SessionShareSnapshot,
  SharePolicyMode,
} from '../types';

// ---- Shared module-level subscription to active desktop shares ----------------------

let cachedShares: SessionShareSnapshot[] = [];
let hydrated = false;
let unsubBridge: (() => void) | null = null;
const shareSubscribers = new Set<() => void>();

const notifyShareSubscribers = () => {
  shareSubscribers.forEach((listener) => listener());
};

const ensureShareSubscription = () => {
  if (typeof window === 'undefined' || !window.ember?.listSessionShares) return;
  if (!unsubBridge && window.ember.onSharesUpdated) {
    unsubBridge = window.ember.onSharesUpdated((next) => {
      cachedShares = next;
      hydrated = true;
      notifyShareSubscribers();
    });
  }
  if (!hydrated) {
    hydrated = true;
    void window.ember
      .listSessionShares()
      .then((list) => {
        cachedShares = list;
        notifyShareSubscribers();
      })
      .catch(() => {});
  }
};

const useActiveShare = (endpointId: string, sessionId: string): SessionShareSnapshot | null => {
  const [, bump] = React.useReducer((n: number) => n + 1, 0);
  React.useEffect(() => {
    shareSubscribers.add(bump);
    ensureShareSubscription();
    return () => {
      shareSubscribers.delete(bump);
    };
  }, []);

  return (
    cachedShares.find((item) => item.endpointId === endpointId && item.sessionId === sessionId) ??
    null
  );
};

// ---- Helpers ------------------------------------------------------------------------

type PromptLimitPreset = '10' | '25' | '50' | 'custom' | 'unlimited';

const generateJoinCode = (): string => {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(6);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
};

const MODE_OPTIONS: Array<{ value: SharePolicyMode; label: string; detail: string }> = [
  {
    value: 'owner-approved',
    label: 'Ask me before running tools',
    detail: 'Recommended. Overrides auto-accept while shared so you approve every tool call in Ember.',
  },
  {
    value: 'chat-only',
    label: 'Chat only',
    detail: 'Disables shell, file, and code tools while shared. Guests can read and chat.',
  },
  {
    value: 'keep-current',
    label: 'Keep current permissions',
    detail: 'Uses this session’s existing permissions. Cross-agent messaging and scheduling stay off.',
  },
];

const presetFromMaxPrompts = (maxPrompts: number | null): { preset: PromptLimitPreset; custom: string } => {
  if (maxPrompts === null) return { preset: 'unlimited', custom: '100' };
  if (maxPrompts === 10 || maxPrompts === 25 || maxPrompts === 50) {
    return { preset: String(maxPrompts) as PromptLimitPreset, custom: '100' };
  }
  return { preset: 'custom', custom: String(maxPrompts) };
};

const resolveMaxPrompts = (preset: PromptLimitPreset, customText: string): number | null => {
  if (preset === 'unlimited') return null;
  if (preset === '10') return 10;
  if (preset === '25') return 25;
  if (preset === '50') return 50;
  const parsed = Number.parseInt(customText, 10);
  if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 10_000) return parsed;
  return 25;
};

type Props = {
  session: Session;
  botIdentity?: AvatarIdentity;
  blobStyle?: BlobStyle;
};

export function ShareSessionButton({ session, botIdentity, blobStyle }: Props) {
  const supported = Boolean(
    typeof window !== 'undefined' &&
      window.ember?.capabilities?.sessionSharing &&
      window.ember?.createSessionShare
  );
  const share = useActiveShare(session.instanceId, session.id);
  const [open, setOpen] = React.useState(false);

  if (!supported || session.kind === 'worker') return null;

  const pillLabel = share
    ? share.paused
      ? 'Paused'
      : share.maxPrompts === null
        ? `Shared · ${share.promptsUsed}`
        : `Shared · ${share.promptsUsed}/${share.maxPrompts}`
    : 'Share';

  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant={share ? 'secondary' : 'ghost'}
            size="sm"
            onClick={() => setOpen(true)}
            aria-label={share ? 'Manage shared session' : 'Share session with a remote guest'}
            className={cn(
              'h-7 gap-1.5 px-2 text-xs',
              share &&
                !share.paused &&
                'border border-emerald-500/35 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-300'
            )}
          >
            {share ? (
              <Radio className={cn('size-3.5', !share.paused && 'animate-pulse')} aria-hidden="true" />
            ) : (
              <Share2 className="size-3.5" aria-hidden="true" />
            )}
            <span className="hidden sm:inline">{pillLabel}</span>
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          {share
            ? 'Live E2EE share is active — click to copy link, pause, or stop sharing'
            : 'Share this session over an end-to-end encrypted link'}
        </TooltipContent>
      </Tooltip>

      <ShareSessionDialog
        open={open}
        onOpenChange={setOpen}
        session={session}
        share={share}
        botIdentity={botIdentity}
        blobStyle={blobStyle}
      />
    </>
  );
}

type DialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  session: Session;
  share: SessionShareSnapshot | null;
  botIdentity?: AvatarIdentity;
  blobStyle?: BlobStyle;
};

export function ShareSessionDialog({
  open,
  onOpenChange,
  session,
  share,
  botIdentity,
  blobStyle,
}: DialogProps) {
  const [mode, setMode] = React.useState<SharePolicyMode>('owner-approved');
  const [preset, setPreset] = React.useState<PromptLimitPreset>('25');
  const [customLimit, setCustomLimit] = React.useState('100');
  const [useJoinCode, setUseJoinCode] = React.useState(false);
  const [joinCode, setJoinCode] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [copied, setCopied] = React.useState(false);

  const shareId = share?.shareId;
  const shareMode = share?.mode;
  const shareMaxPrompts = share?.maxPrompts;

  // Sync form controls when an existing active share is opened or updated.
  React.useEffect(() => {
    if (!open) return;
    setError(null);
    if (shareId && shareMode !== undefined && shareMaxPrompts !== undefined) {
      setMode(shareMode);
      const next = presetFromMaxPrompts(shareMaxPrompts);
      setPreset(next.preset);
      setCustomLimit(next.custom);
    }
  }, [open, shareId, shareMode, shareMaxPrompts]);

  const handleCreate = async () => {
    if (!window.ember?.createSessionShare || busy) return;
    setBusy(true);
    setError(null);
    try {
      const maxPrompts = resolveMaxPrompts(preset, customLimit);
      const created = await window.ember.createSessionShare({
        endpointId: session.instanceId,
        sessionId: session.id,
        title: session.title ?? `Session ${session.id}`,
        botIdentity: {
          title: session.title,
          colorIndex: botIdentity?.colorIndex,
          shapeSeed: botIdentity?.shapeSeed,
          blobStyle,
        },
        mode,
        maxPrompts,
        ...(useJoinCode && joinCode.trim() ? { joinCode: joinCode.trim() } : {}),
      });
      void copyText(created.url).then((ok) => {
        if (!ok) return;
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2_000);
      });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Ember could not start sharing this session. Check your connection and try again.'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleUpdate = async (patch: {
    mode?: SharePolicyMode;
    maxPrompts?: number | null;
    addPrompts?: number;
    paused?: boolean;
  }) => {
    if (!share || !window.ember?.updateSessionShare || busy) return;
    setBusy(true);
    setError(null);
    try {
      await window.ember.updateSessionShare({ shareId: share.shareId, ...patch });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Ember could not update the share settings. Try again.'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async () => {
    if (!share || !window.ember?.stopSessionShare || busy) return;
    setBusy(true);
    setError(null);
    try {
      await window.ember.stopSessionShare(share.shareId);
      onOpenChange(false);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Ember could not stop sharing cleanly. Try again.'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleCopy = () => {
    if (!share) return;
    void copyText(share.url).then((ok) => {
      if (!ok) return;
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2_000);
    });
  };

  const showUnlimitedWarning = preset === 'unlimited';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Share2 className="size-4 text-muted-foreground" aria-hidden="true" />
            <span>{share ? 'Live shared session' : 'Share this session'}</span>
          </DialogTitle>
          <DialogDescription>
            Guests open the link in any browser without Tailscale. Messages and screenshots are
            end-to-end encrypted and stay live only while Ember is running on this computer.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-1 text-sm">
          {share ? (
            <>
              {/* Active share URL + live status */}
              <div className="space-y-2 rounded-lg border bg-muted/25 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-1.5">
                    <Badge
                      variant="secondary"
                      className={cn(
                        'gap-1 font-normal',
                        share.relayStatus === 'connected'
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : 'text-muted-foreground'
                      )}
                    >
                      <ShieldCheck className="size-3" aria-hidden="true" />
                      {share.relayStatus === 'connected'
                        ? 'Relay connected'
                        : share.relayStatus === 'reconnecting'
                          ? 'Reconnecting…'
                          : 'Connecting…'}
                    </Badge>
                    {share.hasJoinCode ? (
                      <Badge variant="secondary" className="gap-1 font-normal text-muted-foreground">
                        <KeyRound className="size-3" aria-hidden="true" />
                        Join code on
                      </Badge>
                    ) : null}
                  </div>
                  <span className="flex items-center gap-1 text-muted-foreground">
                    <Users className="size-3.5" aria-hidden="true" />
                    {share.connectedGuests === 0
                      ? 'No guests yet'
                      : share.guestNames.join(', ')}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <Input
                    readOnly
                    value={share.url}
                    aria-label="End-to-end encrypted share link"
                    onFocus={(event) => event.currentTarget.select()}
                    className="h-8 font-mono text-xs"
                  />
                  <Button type="button" size="sm" variant="secondary" onClick={handleCopy} className="shrink-0 gap-1.5">
                    {copied ? <Check className="size-3.5" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
                    <span>{copied ? 'Copied' : 'Copy'}</span>
                  </Button>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-muted-foreground">
                  <span>
                    Prompts:{' '}
                    <strong className="font-medium text-foreground">
                      {share.maxPrompts === null
                        ? `${share.promptsUsed} used (Unlimited)`
                        : `${share.promptsUsed} of ${share.maxPrompts} used`}
                    </strong>
                  </span>
                  <div className="flex items-center gap-1.5">
                    {share.maxPrompts !== null ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void handleUpdate({ addPrompts: 10 })}
                        className="h-7 gap-1 px-2 text-xs"
                      >
                        <Plus className="size-3" aria-hidden="true" />
                        +10 prompts
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void handleUpdate({ paused: !share.paused })}
                      className="h-7 gap-1 px-2 text-xs"
                    >
                      {share.paused ? (
                        <>
                          <Play className="size-3" aria-hidden="true" />
                          Resume
                        </>
                      ) : (
                        <>
                          <Pause className="size-3" aria-hidden="true" />
                          Pause
                        </>
                      )}
                    </Button>
                  </div>
                </div>
              </div>
            </>
          ) : null}

          {/* Prompt limit selector */}
          <div className="space-y-2">
            <label className="text-xs font-medium text-foreground">Guest prompt limit</label>
            <div className="flex flex-wrap gap-1.5">
              {(['10', '25', '50', 'custom', 'unlimited'] as const).map((option) => (
                <Button
                  key={option}
                  type="button"
                  size="sm"
                  variant={preset === option ? 'default' : 'outline'}
                  disabled={busy}
                  onClick={() => {
                    setPreset(option);
                    if (share && option !== 'custom') {
                      void handleUpdate({ maxPrompts: resolveMaxPrompts(option, customLimit) });
                    }
                  }}
                  className={cn(
                    'h-7 px-2.5 text-xs capitalize',
                    option === 'unlimited' &&
                      preset === 'unlimited' &&
                      'bg-amber-600 text-white hover:bg-amber-700'
                  )}
                >
                  {option}
                </Button>
              ))}
            </div>

            {preset === 'custom' ? (
              <div className="flex items-center gap-2">
                <Input
                  type="number"
                  min={1}
                  max={10000}
                  value={customLimit}
                  onChange={(event) => setCustomLimit(event.target.value)}
                  className="h-8 w-28 text-xs"
                  aria-label="Custom prompt limit"
                />
                {share ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => void handleUpdate({ maxPrompts: resolveMaxPrompts('custom', customLimit) })}
                    className="h-8 text-xs"
                  >
                    Apply limit
                  </Button>
                ) : null}
              </div>
            ) : null}

            {showUnlimitedWarning ? (
              <Alert className="border-amber-500/40 bg-amber-500/10 py-2 text-amber-800 dark:text-amber-200">
                <AlertTriangle className="size-4 text-amber-600 dark:text-amber-300" aria-hidden="true" />
                <AlertDescription className="text-xs">
                  <strong>Use with caution:</strong> Unlimited removes the prompt cap for this link.
                  Anyone with the link can keep prompting and spending your model API budget until you
                  pause, stop sharing, or close Ember.
                </AlertDescription>
              </Alert>
            ) : null}
          </div>

          {/* Tool safety mode */}
          <div className="space-y-2">
            <label className="text-xs font-medium text-foreground">Tool safety while shared</label>
            <div className="space-y-1.5">
              {MODE_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setMode(option.value);
                    if (share) {
                      void handleUpdate({ mode: option.value });
                    }
                  }}
                  className={cn(
                    'flex w-full cursor-pointer flex-col rounded-lg border px-3 py-2 text-left transition-colors',
                    mode === option.value
                      ? 'border-highlight/60 bg-highlight/5'
                      : 'border-border hover:bg-muted/40'
                  )}
                >
                  <span className="text-xs font-medium text-foreground">{option.label}</span>
                  <span className="text-[11px] text-muted-foreground">{option.detail}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Optional join code (creation only) */}
          {!share ? (
            <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-medium text-foreground">Require a join code</div>
                  <div className="text-[11px] text-muted-foreground">
                    Adds a second secret on top of the link so a forwarded URL alone cannot join.
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant={useJoinCode ? 'default' : 'outline'}
                  className="h-7 px-2.5 text-xs"
                  onClick={() => {
                    const next = !useJoinCode;
                    setUseJoinCode(next);
                    if (next && !joinCode) setJoinCode(generateJoinCode());
                  }}
                >
                  {useJoinCode ? 'Enabled' : 'Off'}
                </Button>
              </div>
              {useJoinCode ? (
                <div className="flex items-center gap-2 pt-1">
                  <Input
                    value={joinCode}
                    onChange={(event) => setJoinCode(event.target.value)}
                    placeholder="Join code"
                    maxLength={32}
                    className="h-8 font-mono text-xs tracking-wider"
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    className="h-8 text-xs"
                    onClick={() => setJoinCode(generateJoinCode())}
                  >
                    Regenerate
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}

          {error ? (
            <Alert variant="destructive">
              <AlertDescription className="text-xs">{error}</AlertDescription>
            </Alert>
          ) : null}
        </div>

        <DialogFooter className="gap-2 sm:justify-between">
          {share ? (
            <>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={busy}
                onClick={() => void handleStop()}
                className="gap-1.5"
              >
                <StopCircle className="size-3.5" aria-hidden="true" />
                Stop sharing
              </Button>
              <Button type="button" variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
                Done
              </Button>
            </>
          ) : (
            <>
              <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="button" size="sm" disabled={busy} onClick={() => void handleCreate()}>
                {busy ? 'Creating link…' : 'Create share link'}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
