/**
 * Slider (UI01; R7 of DG6): the kit NumberField with a range, i.e. vernia-ui's bar field (the bar
 * is the value), under the Slider's props. Drag (the press-and-move jump to the pointer is the
 * drag's first change), ↑ ↓ keys and ◂ ▸, a click or Enter to type (junk is refused, Escape
 * reverts) all come from vernia-ui; edits are snapped to `step` here.
 *
 * Differences from the earlier hand-drawn slider: by default the element is a `spinbutton` and a
 * plain click on the bar types a value. `typed={false}` (vernia-ui 0.3.5) restores the old
 * behaviour: a `slider` whose click jumps to the pressed position, with Home / End / PageUp /
 * PageDown. Decimals are fixed to the step's (`fixedPrecision`: 1.00, not 1). Escape during a drag
 * puts the value of the press back (an `onChange` with it, then `onDragEnd`).
 */
import type { HTMLAttributes } from 'react';
import { tidy } from 'vernia-ui';
import { NumberField } from './NumberField';
import { formatValue, precisionOf, slideTo, type SliderRange } from './slider-model';

export type SliderProps = SliderRange & {
  value: number;
  onChange: (value: number) => void;
  /**
   * A pointer drag on the bar: `onDragStart` before its first `onChange`, `onDragEnd` after its
   * last (release, cancel or lost capture). Keyboard and typed changes are `onChange` alone. For an
   * owner that wants one undo step per drag (SB03b).
   */
  onDragStart?: () => void;
  onDragEnd?: () => void;
  /** Accessible name. */
  label: string;
  disabled?: boolean;
  /**
   * `false`: no typing; a click jumps to the pressed position, the element is a `slider`, and
   * Home / End / PageUp / PageDown work. Default: a click types (a `spinbutton`).
   */
  typed?: boolean;
  /** Text for aria-valuetext, e.g. "50 %". */
  valueText?: (v: number) => string;
  /** The root gets `testId`; the bar field `${testId}-slider` (the typing input takes that id). */
  testId?: string;
  /** Extra handlers on the root (e.g. pointer / blur tracking of the owner). */
  rootProps?: Omit<HTMLAttributes<HTMLDivElement>, 'className' | 'children'>;
};

export function Slider(p: SliderProps) {
  const r: SliderRange = { min: p.min, max: p.max, step: p.step };
  const emit = (raw: number) => {
    const v = slideTo(raw, p.value, r);
    if (v !== p.value) p.onChange(v);
  };
  return (
    <div {...p.rootProps} className="rr-slider" data-testid={p.testId}>
      <NumberField
        label={p.label}
        value={p.value}
        min={p.min}
        max={p.max}
        step={p.step}
        snap={p.step > 0 ? tidy(p.step * 10) : undefined} // Shift + ↑ ↓ = ten steps, as before
        precision={precisionOf(r)}
        disabled={p.disabled}
        fixedPrecision
        typed={p.typed}
        valueText={p.valueText ?? ((v) => formatValue(v, r))}
        testId={p.testId ? `${p.testId}-slider` : undefined}
        onDragStart={() => {
          p.onDragStart?.();
        }}
        onDrag={emit}
        onDragEnd={() => p.onDragEnd?.()}
        // vernia-ui puts the value of the press back through onChange before the cancel
        onDragCancel={() => p.onDragEnd?.()}
        onSubmit={emit}
      />
    </div>
  );
}
