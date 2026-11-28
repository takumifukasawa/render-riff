const BTN = 'rounded bg-neutral-700 px-2 py-0.5 hover:bg-neutral-600';

export interface LoadErrorProps {
  message: string | null;
  apiMissing: boolean;
  onRetry: () => void;
}

/** Replaces the blank window while the sketch is not loaded. */
export function LoadScreen({ message, apiMissing, onRetry }: LoadErrorProps) {
  if (apiMissing) {
    return (
      <main className="flex h-screen items-center justify-center bg-neutral-900 text-sm text-red-200">
        <div role="alert">Preload API missing: restart the app.</div>
      </main>
    );
  }
  if (message === null) return <main className="h-screen bg-neutral-900" />;
  return (
    <main className="flex h-screen items-center justify-center bg-neutral-900 text-sm text-red-200">
      <div role="alert" className="flex flex-col items-center gap-3">
        <div>Could not load the sketch: {message}</div>
        <button type="button" className={BTN} onClick={onRetry}>
          Retry
        </button>
      </div>
    </main>
  );
}
