import * as React from 'react';
import { copyText } from '../lib/clipboard';

type Props = {
  children: React.ReactNode;
};

type State = {
  error: Error | null;
  componentStack: string;
  copied: boolean;
};

/**
 * Top-level React error boundary. Records the stack trace to the local crash log (never sent
 * anywhere) and gives the human a calm Reload + Copy recovery screen instead of a blank window.
 */
export class CrashBoundary extends React.Component<Props, State> {
  state: State = { error: null, componentStack: '', copied: false };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    const componentStack = info.componentStack ?? '';
    this.setState({ componentStack });
    void window.ember
      ?.logCrash?.({
        source: 'renderer:react',
        message: error.message || String(error),
        stack: error.stack ?? '',
        componentStack,
      })
      ?.catch(() => {});
  }

  private handleCopy = async () => {
    const { error, componentStack } = this.state;
    const text = [
      error?.message || 'Unknown error',
      error?.stack || '',
      componentStack ? `Component stack:${componentStack}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    const ok = await copyText(text);
    if (ok) {
      this.setState({ copied: true });
      window.setTimeout(() => this.setState({ copied: false }), 2000);
    }
  };

  render(): React.ReactNode {
    const { error, copied } = this.state;
    if (!error) return this.props.children;

    return (
      <div
        role="alert"
        className="flex min-h-screen w-full items-center justify-center bg-background p-6 text-foreground"
      >
        <div className="max-w-lg space-y-4 rounded-xl border border-border bg-card p-6 shadow-sm">
          <div className="space-y-1.5">
            <h1 className="text-lg font-semibold">Ember hit an unexpected screen error</h1>
            <p className="text-sm text-muted-foreground">
              The details were saved locally to your crash log so nothing is lost. Reload the window to get back to your bots.
            </p>
          </div>
          {error.message ? (
            <pre className="max-h-36 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs text-foreground">
              {error.message}
            </pre>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-md bg-primary px-3.5 py-2 text-sm font-medium text-primary-foreground hover:opacity-90"
            >
              Reload window
            </button>
            <button
              type="button"
              onClick={() => void this.handleCopy()}
              className="rounded-md border border-border bg-background px-3.5 py-2 text-sm font-medium hover:bg-muted"
            >
              {copied ? 'Copied details' : 'Copy error details'}
            </button>
          </div>
        </div>
      </div>
    );
  }
}
