/**
 * The VFX panel's bottom line (G3-4b; plan g3-vfx-stack-ui.md "エラーの見せ方"), made like the code
 * editor's ErrorStrip (editor/ErrorStrip.tsx: the kit's `rr-errline`): one line of a fixed height,
 * always there, so nothing above it moves when an error comes or goes. A quiet "OK"; else the chosen
 * error (the first until another is chosen) with "i/n" — pressing it scrolls to the row it names
 * (and selects an expression's column) — and `›` for the next one. A failed rebuild (the file holds
 * the edit, the output the previous version) adds "output unchanged" and Undo. A message that is not
 * an error (a refused op) shows in the same line; so does what an applied edit disconnected outside
 * the file (`warnings`), in place of the "OK" and not as a failure. A refused edit says so before its reason ("Edit not
 * applied"): the panel shows the value from before again, which alone does not tell why.
 */
import { Button, IconButton, Tooltip } from '../kit';
import { effectErrorText, type LocatedVfxError } from './model';
import type { ErrorStripModel } from './strip-model';

export type VfxErrorStripProps = {
  model: ErrorStripModel;
  canUndo: boolean;
  onGo: (e: LocatedVfxError) => void;
  onNext: () => void;
  onUndo: () => void;
};

export function VfxErrorStrip({ model, canUndo, onGo, onNext, onUndo }: VfxErrorStripProps) {
  const n = model.entries.length;
  const shown = n > 0 ? model.entries[model.index]! : null;
  const failing = shown !== null || model.notice !== null || model.buildFailed;
  return (
    <div
      className="rr-errline rr-vfx-strip"
      role="status"
      data-testid="vfx-stack-strip"
      data-failing={failing}
      data-build={model.buildFailed ? 'failed' : undefined}
    >
      {!failing && model.warnings === null && (
        <span className="text-vj-panel-fg-muted shrink-0">OK</span>
      )}
      {!failing && model.warnings !== null && (
        <Tooltip text={model.warnings}>
          <span className="min-w-0 flex-1 truncate" data-testid="vfx-stack-strip-warning">
            {model.warnings}
          </span>
        </Tooltip>
      )}
      {model.refused !== null && (
        <span className="shrink-0 font-semibold" data-testid="vfx-stack-strip-refused">
          {model.refused}:
        </span>
      )}
      {shown && (
        <Button
          variant="ghost"
          truncate
          className="rr-vfx-strip-error font-mono"
          data-testid="vfx-stack-strip-error"
          onClick={() => onGo(shown)}
        >
          {effectErrorText(shown.text)}
        </Button>
      )}
      {!shown && model.notice !== null && (
        <Tooltip text={model.notice}>
          <span className="min-w-0 flex-1 truncate" data-testid="vfx-stack-strip-notice">
            {effectErrorText(model.notice)}
          </span>
        </Tooltip>
      )}
      {n > 1 && (
        <span className="shrink-0 tabular-nums" data-testid="vfx-stack-strip-count">
          {model.index + 1}/{n}
        </span>
      )}
      {n > 1 && (
        <IconButton
          variant="ghost"
          className="shrink-0"
          label="Next error"
          data-testid="vfx-stack-strip-next"
          onClick={onNext}
        >
          ›
        </IconButton>
      )}
      {model.buildFailed && (
        <>
          <span className="rr-tag shrink-0" data-tone="error" data-testid="vfx-stack-strip-build">
            output unchanged
          </span>
          <Button
            className="shrink-0"
            data-testid="vfx-stack-strip-undo"
            tip="The output still runs the previous version; undo the edit that failed to build"
            disabled={!canUndo}
            onClick={onUndo}
          >
            Undo
          </Button>
        </>
      )}
    </div>
  );
}
