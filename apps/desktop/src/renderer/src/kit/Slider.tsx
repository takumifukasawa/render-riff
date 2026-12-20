/**
 * Slider (UI01): role slider with aria-valuenow / valuetext; drag, keyboard (slider-model.ts) and a
 * typed value (Enter / blur commits, Escape reverts, junk is refused and reverts).
 */
import {
  useRef,
  useState,
  type HTMLAttributes,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import {
  formatValue,
  parseTypedValue,
  ratioFromPointer,
  ratioOf,
  sliderKeyValue,
  valueAtRatio,
  type SliderRange,
} from './slider-model';
import { TextField } from './TextField';

export type SliderProps = SliderRange & {
  value: number;
  onChange: (value: number) => void;
  /**
   * A pointer drag on the track: `onDragStart` before its first `onChange`, `onDragEnd` after its
   * last (pointer up or cancel). Keyboard and typed changes are `onChange` alone. For an owner that
   * wants one undo step per drag (SB03b).
   */
  onDragStart?: () => void;
  onDragEnd?: () => void;
  /** Accessible name (also names the typed field "<label> value"). */
  label: string;
  disabled?: boolean;
  /** The typed value next to the track (default on). */
  typed?: boolean;
  /** Text for aria-valuetext, e.g. "50 %". */
  valueText?: (v: number) => string;
  testId?: string;
  /** Extra handlers on the root (e.g. pointer / blur tracking of the owner). */
  rootProps?: Omit<HTMLAttributes<HTMLDivElement>, 'className' | 'children'>;
};

export function Slider(p: SliderProps) {
  const r: SliderRange = { min: p.min, max: p.max, step: p.step };
  const track = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const ratio = ratioOf(p.value, r);
  const endDrag = () => {
    if (!dragging.current) return;
    dragging.current = false;
    p.onDragEnd?.();
  };

  const at = (e: PointerEvent) => {
    const b = track.current!.getBoundingClientRect();
    const v = valueAtRatio(ratioFromPointer(e.clientX, b.left, b.width), r);
    if (v !== p.value) p.onChange(v);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (p.disabled) return;
    const v = sliderKeyValue(e.key, e.shiftKey, p.value, r);
    if (v === null) return;
    e.preventDefault();
    if (v !== p.value) p.onChange(v);
  };

  return (
    <div {...p.rootProps} className="rr-slider" data-testid={p.testId}>
      <div
        ref={track}
        className="rr-slider-track"
        role="slider"
        tabIndex={p.disabled ? -1 : 0}
        aria-label={p.label}
        aria-orientation="horizontal"
        aria-valuemin={p.min}
        aria-valuemax={p.max}
        aria-valuenow={p.value}
        aria-valuetext={p.valueText ? p.valueText(p.value) : formatValue(p.value, r)}
        aria-disabled={p.disabled || undefined}
        data-testid={p.testId ? `${p.testId}-slider` : undefined}
        onKeyDown={onKeyDown}
        onPointerDown={(e) => {
          if (p.disabled || e.button !== 0) return;
          dragging.current = true;
          p.onDragStart?.();
          e.currentTarget.setPointerCapture?.(e.pointerId);
          e.currentTarget.focus({ preventScroll: true });
          at(e);
        }}
        onPointerMove={(e) => {
          if (dragging.current) at(e);
        }}
        onPointerUp={(e) => {
          endDrag();
          e.currentTarget.releasePointerCapture?.(e.pointerId);
        }}
        onPointerCancel={endDrag}
      >
        <div className="rr-slider-fill" style={{ width: `${ratio * 100}%` }} />
        <div className="rr-slider-thumb" style={{ left: `${ratio * 100}%` }} />
      </div>
      {p.typed !== false && (
        <TypedValue
          value={p.value}
          range={r}
          label={`${p.label} value`}
          disabled={p.disabled}
          testId={p.testId ? `${p.testId}-input` : undefined}
          onCommit={p.onChange}
        />
      )}
    </div>
  );
}

function TypedValue(p: {
  value: number;
  range: SliderRange;
  label: string;
  disabled?: boolean;
  testId?: string;
  onCommit: (v: number) => void;
}) {
  const shown = formatValue(p.value, p.range);
  // the text being typed, valid only while the value it was typed against is unchanged
  const [typed, setTyped] = useState<{ text: string; base: string } | null>(null);
  const draft = typed && typed.base === shown ? typed.text : null;
  // the draft as of now: Enter commits and then blurs, and that blur's commit runs before the
  // re-render, so it must not see (and commit) the same text a second time
  const live = useRef<string | null>(null);
  const setDraft = (text: string | null) => {
    live.current = text;
    setTyped(text === null ? null : { text, base: shown });
  };
  const commit = () => {
    const text = live.current !== null && draft !== null ? draft : null;
    setDraft(null);
    if (text === null) return;
    const v = parseTypedValue(text, p.range);
    if (v !== null && v !== p.value) p.onCommit(v);
  };
  return (
    <TextField
      numeric
      className="rr-slider-value"
      aria-label={p.label}
      disabled={p.disabled}
      data-testid={p.testId}
      value={draft ?? shown}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          commit();
          e.currentTarget.blur();
        } else if (e.key === 'Escape') {
          setDraft(null);
          e.currentTarget.blur();
        }
      }}
    />
  );
}
