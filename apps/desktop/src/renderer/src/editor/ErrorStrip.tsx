// The error strip (U04, decision 0013: both layouts, always visible). V01: it sits under the header,
// outside the dock, so no tab state (a sibling tab in front of Code, the narrow window) hides it.
// The current compile error of the shown function (`file:line message`) and that the last good
// pipeline is still running, while the error stands; it disappears on success. V01: the other
// functions whose last apply failed are named too, with a button that shows the first one. Its details (every diagnostic, generated WGSL, "Restart
// compiler") fold out below it. The same strip carries the rest of what used to sit under the
// dock (U02's StatusBar): preload API missing, the file changed on disk (Reload / Keep mine), and
// the short file notices (Saved, Reloaded from disk, ...). Solid backgrounds: never bare text on
// the image.
import { useState } from 'react';
import { DiagnosticsPanel } from './DiagnosticsPanel';
import type { EditorDiagnostic } from './diagnostics';
import { errorStripSummary, type OtherFailing } from './error-strip-model';
import type { Notice } from '../ui/useSketchFile';

/** Buttons on the red rows (#6b7280 border on red-950: 3.34:1). */
const BTN =
  'rounded border border-[var(--vj-control-border)] bg-neutral-800 px-2 hover:bg-neutral-700';
/** Buttons on the amber row (V01: the grey border is 1.88:1 on amber-900; amber-300 is >= 3:1). */
const BTN_AMBER =
  'rounded border border-amber-300 bg-amber-950 px-2 text-amber-50 hover:bg-amber-800';
/** Show (decision 0013: targets >= 32 px) or the dense Production size. */
const size = (large: boolean) => (large ? 'min-h-8 py-1' : 'py-0.5');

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
  /** V01: the other functions whose last apply failed (null / absent: none). */
  others?: OtherFailing | null;
  /** V01: show function `id` (the "Show <label>" button of the other-functions row). */
  onShowFunction?: (id: string) => void;
  /** V01: Show layout, every button >= 32 px (decision 0013). */
  large?: boolean;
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
  others = null,
  onShowFunction,
  large = false,
}: ErrorStripProps) {
  const [open, setOpen] = useState(true);
  const summary = errorStripSummary(diagnostics, text);
  if (!apiMissing && !conflict && !notice && !summary && !others) return null;
  const btn = `${BTN} ${size(large)}`;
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
              className={btn}
              aria-expanded={open}
              data-testid="error-strip-details"
              onClick={() => setOpen((o) => !o)}
            >
              {open ? 'Hide details' : 'Details'}
            </button>
          </div>
          {open && (
            <DiagnosticsPanel
              diagnostics={diagnostics}
              onRestartCompiler={onRestartCompiler}
              large={large}
            />
          )}
        </div>
      )}
      {others && (
        <div
          role="alert"
          className="flex min-w-0 items-center gap-2 border-l-4 border-red-500 bg-red-950 px-2 py-1 text-red-50"
          data-testid="error-strip-others"
        >
          <span className="shrink-0 font-bold">ERROR</span>
          <span className="min-w-0 truncate">{others.text}</span>
          {!summary && (
            <span className="ml-auto shrink-0 text-red-100">last good still running</span>
          )}
          {onShowFunction && (
            <button
              type="button"
              className={`${btn} ${summary ? 'ml-auto' : ''} shrink-0`}
              data-testid="error-strip-show-other"
              onClick={() => onShowFunction(others.firstId)}
            >
              Show {others.firstLabel}
            </button>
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
          <button type="button" className={`${BTN_AMBER} ${size(large)}`} onClick={onReload}>
            Reload
          </button>
          <button type="button" className={`${BTN_AMBER} ${size(large)}`} onClick={onKeepMine}>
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
