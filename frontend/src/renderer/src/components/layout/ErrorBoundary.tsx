import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertOctagon } from 'lucide-react';

/** Global error boundary: logs to the local file through IPC and offers a reload. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    window.pos?.app.logError(`UI crash: ${error.message}`, `${error.stack ?? ''}\n${info.componentStack ?? ''}`);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="flex h-screen items-center justify-center bg-panel p-8">
        <div className="max-w-lg rounded-card border border-line bg-card p-8 text-center">
          <AlertOctagon className="mx-auto h-10 w-10 text-danger" />
          <h1 className="mt-4 text-xl font-semibold">Something went wrong</h1>
          <p className="mt-2 text-sm text-muted">The screen hit an unexpected error. Your cart is saved — reload to continue.</p>
          <pre className="mt-4 max-h-32 overflow-auto rounded-lg bg-zebra p-3 text-left text-[11px] text-muted">{this.state.error.message}</pre>
          <button onClick={() => window.location.reload()} className="mt-6 h-11 rounded-xl bg-accent px-6 font-semibold text-accent-ink hover:bg-accent-dark">
            Reload
          </button>
        </div>
      </div>
    );
  }
}
