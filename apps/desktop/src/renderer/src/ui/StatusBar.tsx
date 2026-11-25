import type { Notice } from './useSketchFile';

export interface StatusBarProps {
  apiMissing: boolean;
  conflict: boolean;
  notice: Notice | null;
  onReload: () => void;
  onKeepMine: () => void;
}

const BTN = 'rounded bg-neutral-700 px-2 py-0.5 hover:bg-neutral-600';

/** Operator-layer status strip (Tailwind, above the operator panel; never over the visuals). */
export function StatusBar({ apiMissing, conflict, notice, onReload, onKeepMine }: StatusBarProps) {
  if (!apiMissing && !conflict && !notice) return null;
  return (
    <div className="flex flex-col text-xs" data-slot="status">
      {apiMissing && (
        <div role="alert" className="bg-red-900 px-3 py-1 text-red-100">
          Preload API missing: the app cannot load, save or compile. Restart the app.
        </div>
      )}
      {conflict && (
        <div
          role="alert"
          className="flex items-center gap-2 bg-amber-900 px-3 py-1 text-amber-100"
          data-slot="conflict"
        >
          File changed on disk
          <button type="button" className={BTN} onClick={onReload}>
            Reload
          </button>
          <button type="button" className={BTN} onClick={onKeepMine}>
            Keep mine
          </button>
        </div>
      )}
      {notice && (
        <div
          role="status"
          className={
            notice.kind === 'error'
              ? 'bg-red-900 px-3 py-1 text-red-100'
              : 'bg-neutral-800 px-3 py-1 text-neutral-200'
          }
          data-slot="notice"
        >
          {notice.text}
        </div>
      )}
    </div>
  );
}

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
