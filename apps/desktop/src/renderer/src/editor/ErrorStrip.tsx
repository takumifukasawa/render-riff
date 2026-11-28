// The strip above the code (U04, decision 0013: both layouts). The current compile error of the
// shown function (`file:line message`) and that the last good pipeline is still running, while the
// error stands; it disappears on success. Its details (every diagnostic, generated WGSL, "Restart
// compiler") fold out below it. The same strip carries the rest of what used to sit under the
// dock (U02's StatusBar): preload API missing, the file changed on disk (Reload / Keep mine), and
// the short file notices (Saved, Reloaded from disk, ...). Solid backgrounds: never bare text on
// the image.
import { useState } from 'react';
import { DiagnosticsPanel } from './DiagnosticsPanel';
import type { EditorDiagnostic } from './diagnostics';
import { errorStripSummary } from './error-strip-model';
import type { Notice } from '../ui/useSketchFile';

const BTN =
  'rounded border border-[var(--vj-control-border)] bg-neutral-800 px-2 py-0.5 hover:bg-neutral-700';

export type ErrorStripProps = {
  diagnostics: readonly EditorDiagnostic[];
  /** The shown function's editor text (for the error's line), null when unknown. */
  text: string | null;
  apiMissing: boolean;
  conflict: boolean;
  notice: Notice | null;
  onReload: () => void;
  onKeepMine: () => void;
  onRestartCompiler?: () => void;
};

export function ErrorStrip({
  diagnostics,
  text,
  apiMissing,
  conflict,
  notice,
  onReload,
  onKeepMine,
  onRestartCompiler,
}: ErrorStripProps) {
  const [open, setOpen] = useState(true);
  const summary = errorStripSummary(diagnostics, text);
  if (!apiMissing && !conflict && !notice && !summary) return null;
  return (
    <div className="relative z-20 flex shrink-0 flex-col text-xs" data-slot="status">
      {apiMissing && (
        <div role="alert" className="bg-red-900 px-3 py-1 text-red-100">
          Preload API missing: the app cannot load, save or compile. Restart the app.
        </div>
      )}
      {summary && (
        <div className="bg-neutral-900 text-neutral-100" data-testid="error-strip">
          <div
            role="alert"
            className="flex min-w-0 items-center gap-2 border-l-4 border-red-500 bg-red-950 px-2 py-1 text-red-50"
          >
            <span className="shrink-0 font-bold">ERROR</span>
            <span className="shrink-0 rounded bg-red-900 px-1">{summary.stage}</span>
            <span className="min-w-0 truncate font-mono" data-testid="error-strip-message">
              {summary.location} {summary.message}
              {summary.more > 0 ? ` (+${summary.more} more)` : ''}
            </span>
            <span className="ml-auto shrink-0 text-red-100" data-testid="error-strip-last-good">
              last good still running
            </span>
            <button
              type="button"
              className={BTN}
              aria-expanded={open}
              data-testid="error-strip-details"
              onClick={() => setOpen((o) => !o)}
            >
              {open ? 'Hide details' : 'Details'}
            </button>
          </div>
          {open && (
            <DiagnosticsPanel diagnostics={diagnostics} onRestartCompiler={onRestartCompiler} />
          )}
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
