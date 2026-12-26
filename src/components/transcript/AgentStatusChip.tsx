import * as React from 'react';
import { useReducedMotion } from 'motion/react';
import { cn } from '@/lib/utils';

type Props = {
  active: boolean;
  backgroundWork: boolean;
  label: string;
  children: React.ReactNode;
};

export default function AgentStatusChip({ active, backgroundWork, label, children }: Props) {
  const chip = React.useRef<HTMLDivElement>(null);
  const surface = React.useRef<HTMLSpanElement>(null);
  const content = React.useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const revealAt = React.useRef(0);

  // Only the painted shell changes width. The label always lays out at its final
  // size, so wrapping a long status never feeds back into transcript scrolling.
  React.useLayoutEffect(() => {
    const root = chip.current;
    const shell = surface.current;
    if (!root || !shell?.animate || reduced) return;
    const circle = 28;
    revealAt.current = performance.now() + 350;
    const easing = 'cubic-bezier(.32,0,.18,1)';
    let width = root.offsetWidth;
    let resize = shell.animate(
      [{ width: `${circle}px`, height: `${circle}px` }, { width: `${width}px`, height: `${root.offsetHeight}px` }],
      { delay: 240, duration: 330, easing, fill: 'backwards' }
    );
    const appear = root.animate(
      [{ opacity: 0, transform: 'scale(.8)' }, { opacity: 1, transform: 'none' }],
      { delay: 110, duration: 150, easing: 'cubic-bezier(.22,.75,.28,1)', fill: 'backwards' }
    );
    const observer = new ResizeObserver(() => {
      if (root.offsetWidth === width) return;
      const from = resize.playState === 'finished' ? `${width}px` : getComputedStyle(shell).width;
      width = root.offsetWidth;
      resize.cancel();
      resize = shell.animate([{ width: from }, { width: `${width}px` }], { duration: 280, easing });
    });
    observer.observe(root);
    return () => {
      observer.disconnect();
      resize.cancel();
      appear.cancel();
    };
  }, [reduced]);

  React.useLayoutEffect(() => {
    if (reduced) return;
    const fade = content.current?.animate?.([{ opacity: 0 }, { opacity: 1 }], {
      delay: Math.max(65, revealAt.current - performance.now()), duration: 160, fill: 'backwards',
    });
    return () => fade?.cancel();
  }, [label, reduced]);

  return (
    <div ref={chip} data-agent-chip="" className="relative isolate inline-flex min-w-0 origin-[14px_center] items-center gap-2 px-[11px] py-[5px] text-[12px] text-muted-foreground">
      <span ref={surface} aria-hidden="true" className="pointer-events-none absolute left-0 top-1/2 -z-10 h-full w-full -translate-y-1/2 rounded-full border border-border/70 bg-card/70" />
      <span aria-hidden="true" className={cn(
        'size-1.5 flex-none rounded-full',
        backgroundWork ? 'bg-success' : 'bg-[var(--bot-accent,var(--highlight))]',
        active && 'motion-safe:animate-pulse'
      )} />
      <div ref={content} className="flex min-w-0 items-center">{children}</div>
    </div>
  );
}
