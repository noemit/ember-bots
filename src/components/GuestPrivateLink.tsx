import * as React from 'react';
import { Camera, ChevronDown, Copy, FileText, Image as ImageIcon, Lock, MonitorSmartphone, Sparkles } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { copyText } from '@/lib/clipboard';
import { cn } from '@/lib/utils';
import { buildPrivateLinkPrompt, type GuestLinkAction, type GuestLinkKind } from '../lib/guestLinks';
import { useGuestLinks } from './guestLinkContext';

type Props = {
  target: string;
  kind: Exclude<GuestLinkKind, 'public-web'>;
  children: React.ReactNode;
  className?: string;
};

const primaryConfig = (
  kind: Exclude<GuestLinkKind, 'public-web'>
): { badge: string; action: GuestLinkAction; title: string } => {
  switch (kind) {
    case 'private-web':
      return {
        badge: 'Request screenshot',
        action: 'screenshot',
        title: 'Private host link — pre-fill a request asking the agent for an inline screenshot',
      };
    case 'local-image':
      return {
        badge: 'Show inline',
        action: 'show-image',
        title: 'Local image on host — pre-fill a request asking the agent to show it inline',
      };
    case 'local-doc':
    case 'local-file':
      return {
        badge: 'Ask to show',
        action: 'show-file',
        title: 'Local file on host — pre-fill a request asking the agent for an excerpt',
      };
  }
};

export default function GuestPrivateLink({ target, kind, children, className }: Props) {
  const guestLinks = useGuestLinks();
  const [open, setOpen] = React.useState(false);
  const [copied, setCopied] = React.useState(false);

  if (!guestLinks) {
    return <span className={className}>{children}</span>;
  }

  const primary = primaryConfig(kind);

  const triggerPrefill = (action: GuestLinkAction) => {
    guestLinks.prefillPrompt(buildPrivateLinkPrompt(target, action));
    setOpen(false);
  };

  return (
    <span className="inline-flex flex-wrap items-center gap-1 align-baseline">
      <span
        className={cn(
          'inline-flex items-center gap-1 break-all rounded bg-muted/60 px-1 py-0.5 font-mono text-[0.9em] text-foreground/90',
          className
        )}
        title="Only reachable on the host's private network"
      >
        <Lock className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span>{children}</span>
      </span>
      <span className="inline-flex items-center overflow-hidden rounded-full border border-border/80 bg-background/90 text-[11px] leading-none shadow-2xs">
        <button
          type="button"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            triggerPrefill(primary.action);
          }}
          title={primary.title}
          className="inline-flex cursor-pointer items-center gap-1 px-2 py-1 font-medium text-foreground/85 transition-colors hover:bg-accent hover:text-foreground"
        >
          {kind === 'private-web' ? (
            <Camera className="size-3 shrink-0 text-[var(--bot-accent,currentColor)]" aria-hidden="true" />
          ) : kind === 'local-image' ? (
            <ImageIcon className="size-3 shrink-0 text-[var(--bot-accent,currentColor)]" aria-hidden="true" />
          ) : (
            <FileText className="size-3 shrink-0 text-[var(--bot-accent,currentColor)]" aria-hidden="true" />
          )}
          <span>{primary.badge}</span>
        </button>
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label="More actions for private link"
              onClick={(event) => {
                event.stopPropagation();
              }}
              className="inline-flex cursor-pointer items-center border-l border-border/70 px-1 py-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <ChevronDown className="size-3" aria-hidden="true" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-64 p-1.5 text-xs">
            <div className="px-2 py-1.5 text-[11px] text-muted-foreground">
              Only reachable on the host computer. Clicking an option pre-fills your draft without sending.
            </div>
            {kind === 'private-web' ? (
              <>
                <button
                  type="button"
                  onClick={() => triggerPrefill('screenshot')}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-accent"
                >
                  <Camera className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span>Request screenshot</span>
                </button>
                <button
                  type="button"
                  onClick={() => triggerPrefill('screenshot-responsive')}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-accent"
                >
                  <MonitorSmartphone className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span>Desktop + mobile screenshots</span>
                </button>
                <button
                  type="button"
                  onClick={() => triggerPrefill('summarize')}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-accent"
                >
                  <Sparkles className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span>Summarize page &amp; check errors</span>
                </button>
              </>
            ) : kind === 'local-image' ? (
              <button
                type="button"
                onClick={() => triggerPrefill('show-image')}
                className="flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-accent"
              >
                <ImageIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>Show image inline</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => triggerPrefill('show-file')}
                className="flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-accent"
              >
                <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>Ask agent for excerpt</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                void copyText(target).then((ok) => {
                  if (!ok) return;
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 1_500);
                });
              }}
              className="mt-0.5 flex w-full cursor-pointer items-center gap-2 rounded-sm border-t border-border/60 px-2 py-1.5 text-left text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <Copy className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{copied ? 'Copied link' : 'Copy link text'}</span>
            </button>
          </PopoverContent>
        </Popover>
      </span>
    </span>
  );
}
