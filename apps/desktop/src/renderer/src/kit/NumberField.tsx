/**
 * NumberField (SC03; kit part since TB7b, decision 0029 D7; vernia-ui inside since K2 of DG6,
 * decision 0041): vernia-ui's NumberField (vertical drag speed, Ctrl / Alt / Shift / Q mid-drag,
 * ◂ ▸, ↑ ↓, expressions, click or Enter to type) under the kit's callback contract: one transaction
 * per drag (onDragStart → onDrag… → onDragEnd / onDragCancel / onDragLost) and one per discrete
 * edit (onSubmit; not when the value is unchanged). Escape during a drag cancels it and is claimed
 * (FX1), so it is not a deselect.
 *
 * Theme: the root is `<html>` (class `vn` + the `--vn-*` variables, kit/vernia-theme.ts, set once
 * in main.tsx). The wrapper only carries `rr-vernia` for the kit's own rules. The stylesheet is
 * imported in a cascade layer (index.css `layer(vernia)`), so the kit's unlayered rules win.
 */
import { NumberField as VnNumberField, stepSize, tidy, type DragEnd } from 'vernia-ui';
import { useEffect, useLayoutEffect, useReducer, useRef } from 'react';
import { addEscapeClaim } from './escape-claims';
import { Tooltip } from './Tooltip';

export type NumberFieldProps = {
  value: number;
  /** Value change per dragged pixel. */
  step: number;
  /** Decimals shown. */
  precision: number;
  /** Accessible name (e.g. "Position x"). */
  label: string;
  /** Hint text: the kit Tooltip (`data-tip` on the element vernia-ui renders), like Button's `tip`. */
  tip?: string;
  testId?: string;
  /** Both given: vernia-ui draws the range as a bar (the Slider's look) and clamps to it. */
  min?: number;
  max?: number;
  /** Snap interval (Q while dragging, Shift + ↑ ↓); default 10 key steps (`snapFor`). */
  snap?: number;
  /** Shown after the value in a dim grey. */
  unit?: string;
  /** aria-valuetext of the spinbutton (vernia-ui sets none). */
  valueText?: string;
  disabled?: boolean;
  onDragStart: () => void;
  onDrag: (v: number) => void;
  onDragEnd: () => void;
  onDragCancel: () => void;
  /**
   * The pointer capture was taken away mid-drag (window lost focus, ...). Absent: `onDragEnd`
   * (R412 keeps what was done); a record drag passes its cancel here (0031 D6).
   */
  onDragLost?: () => void;
  onSubmit: (v: number) => void;
};

/** Snap (Q while dragging, Shift + ↑ ↓) = 10 key steps (Position: step 0.01 → ↑ 0.1, snap 1). */
export const snapFor = (step: number, precision: number): number =>
  tidy(stepSize({ step, snap: step, precision }) * 10);

export function NumberField(p: NumberFieldProps) {
  const root = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  // vernia-ui switches to typing on its own state; a render of this wrapper after each
  // interaction re-tags the element it shows (the spinbutton or the typing input)
  const [, touched] = useReducer((n: number) => n + 1, 0);

  useEffect(() => addEscapeClaim(() => dragging.current), []); // FX1: Escape cancels, not a deselect

  // the kit contract: `testId` (and `data-typing` while typing) on the element the user works with
  useLayoutEffect(() => {
    const el = root.current?.querySelector<HTMLElement>('input, [role="spinbutton"]');
    if (!el) return;
    if (p.testId) el.setAttribute('data-testid', p.testId);
    if (el.tagName === 'INPUT') el.setAttribute('data-typing', 'true');
    else if (p.valueText !== undefined) el.setAttribute('aria-valuetext', p.valueText);
  });

  const end = (how: DragEnd) => {
    dragging.current = false;
    if (how === 'commit') p.onDragEnd();
    else if (how === 'cancel') p.onDragCancel();
    else (p.onDragLost ?? p.onDragEnd)(); // 0031 D6: a record drag cancels on a lost capture
  };

  const field = (
    <div
      ref={root}
      className="rr-vernia"
      onPointerUp={touched}
      onKeyDown={touched}
      onBlur={touched}
    >
      <VnNumberField
        label={p.label}
        value={p.value}
        spec={{
          step: p.step,
          snap: p.snap ?? snapFor(p.step, p.precision),
          precision: p.precision,
          ...(p.min !== undefined && p.max !== undefined ? { min: p.min, max: p.max } : {}),
          ...(p.unit ? { unit: p.unit } : {}),
        }}
        disabled={p.disabled}
        onChange={(v) => {
          if (dragging.current) p.onDrag(v);
          else if (v !== p.value) p.onSubmit(v);
        }}
        onDragStart={() => {
          dragging.current = true;
          p.onDragStart();
        }}
        onDragEnd={end}
      />
    </div>
  );
  // the kit Tooltip (data-tip on the wrapper), not vernia-ui's native title
  return p.tip ? <Tooltip text={p.tip}>{field}</Tooltip> : field;
}
