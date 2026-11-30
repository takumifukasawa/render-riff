import { Button } from '../kit';

export interface LoadErrorProps {
  message: string | null;
  apiMissing: boolean;
  onRetry: () => void;
}

/** Replaces the blank window while the sketch is not loaded. */
export function LoadScreen({ message, apiMissing, onRetry }: LoadErrorProps) {
  if (apiMissing) {
    return (
      <main className="flex h-screen items-center justify-center bg-vj-panel text-vj-state-danger-fg text-sm">
        <div role="alert">Preload API missing: restart the app.</div>
      </main>
    );
  }
  if (message === null) return <main className="bg-vj-panel h-screen" />;
  return (
    <main className="flex h-screen items-center justify-center bg-vj-panel text-vj-state-danger-fg text-sm">
      <div role="alert" className="flex flex-col items-center gap-3">
        <div>Could not load the sketch: {message}</div>
        <Button onClick={onRetry}>Retry</Button>
      </div>
    </main>
  );
}
