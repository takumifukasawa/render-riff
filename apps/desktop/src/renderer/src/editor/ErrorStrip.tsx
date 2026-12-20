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
import { Button, Tooltip } from '../kit';
import { DiagnosticsPanel } from './DiagnosticsPanel';
import { isCompilerUnavailable, type EditorDiagnostic } from './diagnostics';
import { errorStripSummary, type OtherFailing } from './error-strip-model';
import type { Notice } from '../ui/useSketchFile';

/**
 * The line's fixed height (U08): the same with and without an error, so the dock never moves.
 * Show: 36 px (its buttons are 32 px); Production: 32 px (UI02: its kit buttons are 28 px).
 */
export const errorLineHeight = (large: boolean) => (large ? 'h-9' : 'h-8');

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
  const size = large ? 'lg' : 'md';
  const restart = onRestartCompiler && isCompilerUnavailable(diagnostics);
  return (
    <div
      className="relative z-20 shrink-0 text-xs"
      data-slot="status"
      data-testid="error-line"
      data-state={failing ? 'error' : 'ok'}
    >
      <div
        className={`rr-errline flex ${errorLineHeight(large)} min-w-0 items-center gap-2 overflow-hidden px-2 whitespace-nowrap`}
        data-failing={failing}
      >
        {apiMissing ? (
          <span role="alert" className="min-w-0 truncate font-semibold">
            Preload API missing: the app cannot load, save or compile. Restart the app.
          </span>
        ) : (
          !summary &&
          !others && (
            <Tooltip text="No errors: every function's last apply succeeded">
              <span className="text-vj-panel-fg-muted shrink-0" data-testid="error-line-ok">
                OK
              </span>
            </Tooltip>
          )
        )}
        {!apiMissing && summary && (
          <div role="alert" className="rr-errline-main" data-testid="error-strip">
            <span className="shrink-0 font-bold">ERROR</span>
            <span className="rr-tag shrink-0" data-tone="error">
              {summary.stage}
            </span>
            <span className="min-w-0 flex-1 truncate font-mono" data-testid="error-strip-message">
              {summary.location} {summary.message}
              {summary.more > 0 ? ` (+${summary.more} more)` : ''}
            </span>
            <span className="shrink-0" data-testid="error-strip-last-good">
              last good still running
            </span>
            {restart && (
              <Button
                size={size}
                className="shrink-0"
                data-slot="restart-compiler"
                onClick={onRestartCompiler}
              >
                Restart compiler
              </Button>
            )}
            <Button
              size={size}
              className="shrink-0"
              aria-expanded={open}
              data-testid="error-strip-details"
              tip="Every diagnostic and the generated WGSL, over the code"
              onClick={() => setOpen((o) => !o)}
            >
              {open ? 'Hide details' : 'Details'}
            </Button>
          </div>
        )}
        {!apiMissing && others && (
          <div
            role="alert"
            className={`rr-errline-others${summary ? ' rr-errline-others-narrow' : ''}`}
            data-testid="error-strip-others"
          >
            {!summary && <span className="shrink-0 font-bold">ERROR</span>}
            <Tooltip text={others.text}>
              <span className="min-w-0 flex-1 truncate">{others.text}</span>
            </Tooltip>
            {!summary && <span className="shrink-0">last good still running</span>}
            {onShowFunction && (
              <Button
                size={size}
                className="rr-errline-show-other"
                data-testid="error-strip-show-other"
                onClick={() => onShowFunction(others.firstId)}
              >
                Show {others.firstLabel}
              </Button>
            )}
          </div>
        )}
        {notice && (
          <Tooltip text={notice.text}>
            <span
              role="status"
              className="rr-tag rr-errline-notice"
              data-tone={notice.kind === 'error' ? 'error' : undefined}
              data-slot="notice"
            >
              {notice.text}
            </span>
          </Tooltip>
        )}
        {conflict && (
          <div
            role="alert"
            className={`rr-errline-warn${notice ? '' : ' rr-push-end'}`}
            data-slot="conflict"
          >
            File changed on disk
            <Button size={size} onClick={onReload}>
              Reload
            </Button>
            <Button size={size} onClick={onKeepMine}>
              Keep mine
            </Button>
          </div>
        )}
      </div>
      {summary && open && (
        // over the dock (absolute): opening the details never moves the code
        <div className="rr-errline-details absolute" data-testid="error-strip-details-panel">
          <DiagnosticsPanel diagnostics={diagnostics} large={large} />
        </div>
      )}
    </div>
  );
}
