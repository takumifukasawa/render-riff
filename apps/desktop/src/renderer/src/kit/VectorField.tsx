/**
 * VectorField (K6 of DG6, decision 0041): vernia-ui's VectorField (2-4 joined NumberFields, an
 * optional ratio lock) under the kit's callback contract, per vector: one transaction per drag of
 * any axis (onDragStart → onDrag… → onDragEnd / onDragCancel / onDragLost) and one per discrete edit
 * (onSubmit; not when the vector is unchanged). A locked change moves several components at once,
 * so it is still ONE transaction: the callbacks carry the whole vector (`next`) and the axis the
 * user works on (`index`). Escape during a drag cancels it and is claimed (FX1).
 *
 * vernia-ui reports a drag start without the field index, so `onDragStart(index)` is called
 * lazily, just before the drag's first `onDrag`: a drag that never changes the value starts and
 * ends nothing.
 *
 * Test ids: `${testId}-${axis}` on each field's spinbutton (or the typing input), `axis` being the
 * lower-case name from `axes`.
 */
import { VectorField as VnVectorField } from 'vernia-ui/experimental';
import { useEffect, useLayoutEffect, useReducer, useRef } from 'react';
import { addEscapeClaim } from './escape-claims';
import { snapFor } from './NumberField';
import type { DragEnd } from 'vernia-ui';

export type VectorFieldProps = {
  value: readonly number[];
  /** Axis names, lower case ("x", "y", "z"); shown upper case and used in the test ids. */
  axes: readonly string[];
  /** Value change per dragged pixel. */
  step: number;
  precision: number;
  /** Accessible name of the group (e.g. "Position"). */
  label: string;
  testId: string;
  disabled?: boolean;
  /** Ratio lock (vernia-ui's chain button shows when `onLockChange` is given). */
  lock?: boolean;
  onLockChange?: (lock: boolean) => void;
  /** Before the first `onDrag` of a drag; `index` = the axis being dragged. */
  onDragStart: (index: number) => void;
  /** `next` = the whole vector (the other axes moved too when locked). */
  onDrag: (next: number[], index: number) => void;
  onDragEnd: () => void;
  onDragCancel: () => void;
  /** Pointer capture lost mid-drag. Absent: `onDragEnd` (R412); a record drag cancels (0031 D6). */
  onDragLost?: () => void;
  onSubmit: (next: number[], index: number) => void;
};

const same = (a: readonly number[], b: readonly number[]): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

export function VectorField(p: VectorFieldProps) {
  const root = useRef<HTMLDivElement>(null);
  const dragging = useRef(false); // a vernia-ui drag is in progress
  const started = useRef(false); // `onDragStart` was called for it
  const [, touched] = useReducer((n: number) => n + 1, 0);

  useEffect(() => addEscapeClaim(() => dragging.current), []); // FX1

  useLayoutEffect(() => {
    const els = root.current?.querySelectorAll<HTMLElement>('input, [role="spinbutton"]');
    els?.forEach((el, i) => {
      el.setAttribute('data-testid', `${p.testId}-${p.axes[i] ?? i}`);
      if (el.tagName === 'INPUT') el.setAttribute('data-typing', 'true');
      else el.removeAttribute('data-typing');
    });
  });

  const end = (how: DragEnd) => {
    const had = started.current;
    dragging.current = false;
    started.current = false;
    if (!had) return;
    if (how === 'commit') p.onDragEnd();
    else if (how === 'cancel') p.onDragCancel();
    else (p.onDragLost ?? p.onDragEnd)();
  };

  const spec = { step: p.step, snap: snapFor(p.step, p.precision), precision: p.precision };

  return (
    <div
      ref={root}
      className="rr-vernia rr-vector-field"
      onPointerUp={touched}
      onKeyDown={touched}
      onBlur={touched}
    >
      <VnVectorField
        label={p.label}
        value={p.value}
        axes={p.axes.map((a) => a.toUpperCase())}
        spec={spec}
        disabled={p.disabled}
        lock={p.lock}
        onLockChange={p.onLockChange}
        onChange={(next, index) => {
          if (dragging.current) {
            if (!started.current) {
              started.current = true;
              p.onDragStart(index);
            }
            p.onDrag(next, index);
          } else if (!same(next, p.value)) p.onSubmit(next, index);
        }}
        onDragStart={() => {
          dragging.current = true;
          started.current = false;
        }}
        onDragEnd={end}
      />
    </div>
  );
}
