import { Button } from '@/components/ui/button';
import { outageCopy, type SilentInstance } from '@/lib/instanceHealth';

/** Outside the scrolling workspace so even a persistent notice never covers column actions. */
export function InstanceOutageToasts({ entries, retrying, onRetry, onDismiss, onSettings }: {
  entries: readonly SilentInstance[];
  retrying: boolean;
  onRetry: () => void;
  onDismiss: (entry: SilentInstance) => void;
  onSettings: () => void;
}) {
  return (
    <section aria-label="Connection notices" className="min-w-0 shrink-0">
      {/* A stable, text-only live region: polling and Retry spinners do not re-announce controls. */}
      <span className="sr-only" role="status" aria-atomic="true">
        {entries.map(entry => entry.label + ': ' + outageCopy(entry).status + '.').join(' ')}
      </span>
      {entries.length > 0 && (
        <div className="max-h-[min(30dvh,15rem)] overflow-y-auto overscroll-contain border-b bg-muted/40" tabIndex={0} aria-label="Connection warnings">
          {entries.map(entry => {
            const copy = outageCopy(entry);
            return (
              <article key={entry.instanceId} data-testid="instance-outage-toast" className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b px-3 py-1 last:border-0">
                <div className="min-w-0 flex-[1_1_24rem]">
                  <h2 className="break-words text-sm font-medium">{entry.label} · {copy.status}</h2>
                  <p className="text-xs leading-relaxed text-muted-foreground">{copy.detail}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {copy.retryable ? <>
                    <Button className="min-h-11" size="sm" variant="outline" disabled={retrying} onClick={onRetry} aria-label={'Retry ' + entry.label}>{retrying ? 'Checking…' : 'Retry'}</Button>
                    <Button className="min-h-11" size="sm" variant="ghost" onClick={() => onDismiss(entry)} aria-label={'Stop warning about ' + entry.label}>Dismiss</Button>
                  </> : <Button className="min-h-11" size="sm" variant="outline" onClick={onSettings} aria-label={'Connection settings for ' + entry.label}>Settings</Button>}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
