// The error line (U04 error strip; V01: under the header, outside the dock, so no tab state hides
// it; U08, decision 0013 addendum "user try-out": a FIXED one-line slot). It is always there, in
// both layouts at every width, and always one line of the same height: a quiet "OK" when nothing
// fails, red with the error when something does, so nothing below it moves when an error appears
// or clears. On error: the shown function's error (`file:line message`), the other functions whose
// last apply failed ("N other functions failing: ...", with a button that shows the first one) and
// that the last good pipeline is still running. Every diagnostic (+ generated WGSL) opens on
// demand in a details panel OVER the dock (it never pushes the code down); after the compiler gave
// up, "Restart compiler" sits on the line. The line also carries the rest of what used to sit
// under the dock (U02's StatusBar): preload API missing, the file changed on disk (Reload / Keep
// mine) and the short file notices (Saved, Reloaded from disk, ...). Solid backgrounds: never bare
// text on the image.
import { useState } from 'react';
import { DiagnosticsPanel } from './DiagnosticsPanel';
import { isCompilerUnavailable, type EditorDiagnostic } from './diagnostics';
import { errorStripSummary, type OtherFailing } from './error-strip-model';
import type { Notice } from '../ui/useSketchFile';

/** Buttons on the red line (#6b7280 border on red-950: 3.34:1). */
const BTN =
  'shrink-0 rounded border border-[var(--vj-control-border)] bg-neutral-800 px-2 hover:bg-neutral-700';
/** Buttons on the amber part (V01: the grey border is 1.88:1 on amber-900; amber-300 is >= 3:1). */
const BTN_AMBER =
  'shrink-0 rounded border border-amber-300 bg-amber-950 px-2 text-amber-50 hover:bg-amber-800';
/** Show (decision 0013: targets >= 32 px) or the dense Production size. */
const size = (large: boolean) => (large ? 'min-h-8 py-1' : 'py-0');
/**
 * The line's fixed height (U08): the same with and without an error, so the dock never moves.
 * Show: 36 px (its buttons are 32 px); Production: 28 px.
 */
export const errorLineHeight = (large: boolean) => (large ? 'h-9' : 'h-7');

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
  /** V01: show function `id` (the "Show <label>" button of the other-functions part). */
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
  const [open, setOpen] = useState(false);
  const summary = errorStripSummary(diagnostics, text);
  const failing = apiMissing || summary !== null || others !== null;
  const btn = `${BTN} ${size(large)}`;
  const restart = onRestartCompiler && isCompilerUnavailable(diagnostics);
  return (
    <div
      className="relative z-20 shrink-0 text-xs"
      data-slot="status"
      data-testid="error-line"
      data-state={failing ? 'error' : 'ok'}
    >
      <div
        className={`flex ${errorLineHeight(large)} min-w-0 items-center gap-2 overflow-hidden border-b px-2 whitespace-nowrap ${
          failing
            ? 'border-red-500 bg-red-950 text-red-50'
            : 'border-vj-panel-border bg-vj-panel text-vj-panel-fg'
        }`}
      >
        {apiMissing ? (
          <span role="alert" className="min-w-0 truncate font-semibold">
            Preload API missing: the app cannot load, save or compile. Restart the app.
          </span>
        ) : (
          !summary &&
          !others && (
            <span
              className="text-vj-panel-fg-muted shrink-0"
              data-testid="error-line-ok"
              title="No errors: every function's last apply succeeded"
            >
              OK
            </span>
          )
        )}
        {!apiMissing && summary && (
          <div
            role="alert"
            className="flex min-w-[8rem] flex-1 items-center gap-2"
            data-testid="error-strip"
          >
            <span className="shrink-0 font-bold">ERROR</span>
            <span className="shrink-0 rounded bg-red-900 px-1">{summary.stage}</span>
            <span className="min-w-0 flex-1 truncate font-mono" data-testid="error-strip-message">
              {summary.location} {summary.message}
              {summary.more > 0 ? ` (+${summary.more} more)` : ''}
            </span>
            <span className="shrink-0 text-red-100" data-testid="error-strip-last-good">
              last good still running
            </span>
            {restart && (
              <button
                type="button"
                className={btn}
                data-slot="restart-compiler"
                onClick={onRestartCompiler}
              >
                Restart compiler
              </button>
            )}
            <button
              type="button"
              className={btn}
              aria-expanded={open}
              data-testid="error-strip-details"
              title="Every diagnostic and the generated WGSL, over the code"
              onClick={() => setOpen((o) => !o)}
            >
              {open ? 'Hide details' : 'Details'}
            </button>
          </div>
        )}
        {!apiMissing && others && (
          <div
            role="alert"
            className={`flex min-w-[9rem] items-center gap-2 ${summary ? 'max-w-[45%] shrink' : 'flex-1'}`}
            data-testid="error-strip-others"
          >
            {!summary && <span className="shrink-0 font-bold">ERROR</span>}
            <span className="min-w-0 flex-1 truncate" title={others.text}>
              {others.text}
            </span>
            {!summary && <span className="shrink-0 text-red-100">last good still running</span>}
            {onShowFunction && (
              <button
                type="button"
                className={`${btn} max-w-[10rem] truncate`}
                data-testid="error-strip-show-other"
                onClick={() => onShowFunction(others.firstId)}
              >
                Show {others.firstLabel}
              </button>
            )}
          </div>
        )}
        {notice && (
          <span
            role="status"
            className={`ml-auto min-w-0 shrink truncate rounded px-2 ${
              notice.kind === 'error'
                ? 'bg-red-900 text-red-100'
                : 'bg-neutral-800 text-neutral-200'
            }`}
            data-slot="notice"
            title={notice.text}
          >
            {notice.text}
          </span>
        )}
        {conflict && (
          <div
            role="alert"
            className={`${notice ? '' : 'ml-auto'} flex shrink-0 items-center gap-1 rounded border border-amber-300 bg-amber-900 px-2 text-amber-100`}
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
      </div>
      {summary && open && (
        // over the dock (absolute): opening the details never moves the code
        <div
          className="absolute inset-x-0 top-full max-h-[50vh] overflow-auto border-b border-red-500 shadow-lg"
          data-testid="error-strip-details-panel"
        >
          <DiagnosticsPanel diagnostics={diagnostics} large={large} />
        </div>
      )}
    </div>
  );
}
