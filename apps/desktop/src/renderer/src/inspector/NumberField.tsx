/**
 * A number field of the entity inspector (SC03; Unity / Blender style): drag it left / right to
 * scrub the value (Shift x10, Alt x0.1; Escape during the drag puts the value back), click (or
 * Enter) to type a value (Enter / leaving the field commits, Escape cancels). The owner maps the
 * callbacks to ONE scene transaction per drag / per typed entry (scene-edits.ts).
 */
import { useEffect, useRef, useState } from 'react';
import { FIELD_CLASS } from './controls';
import {
  formatNumber,
  parseNumberText,
  SCRUB_THRESHOLD_PX,
  scrubValue,
} from './number-field-model';

export type NumberFieldProps = {
  value: number;
  /** Value change per dragged pixel. */
  step: number;
  /** Decimals shown. */
  precision: number;
  /** Accessible name (e.g. "Position x"). */
  label: string;
  testId: string;
  disabled?: boolean;
  onDragStart: () => void;
  onDrag: (v: number) => void;
  onDragEnd: () => void;
  onDragCancel: () => void;
  onSubmit: (v: number) => void;
};

type Press = { x: number; start: number; dragging: boolean; id: number };

export function NumberField(p: NumberFieldProps) {
  const [typing, setTyping] = useState<string | null>(null);
  const press = useRef<Press | null>(null);
  const latest = useRef(p);
  useEffect(() => {
    latest.current = p;
  });

  // Escape during a drag: back to the value before it (the owner rolls the transaction back)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !press.current?.dragging) return;
      e.preventDefault();
      e.stopPropagation();
      press.current = null;
      latest.current.onDragCancel();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  // unmounted mid-drag (the entity went away): close the transaction
  useEffect(
    () => () => {
      if (press.current?.dragging) latest.current.onDragEnd();
    },
    [],
  );

  const shown = formatNumber(p.value, p.precision);

  if (typing !== null) {
    const done = (commit: boolean) => {
      const v = parseNumberText(typing);
      setTyping(null);
      if (commit && v !== null && v !== p.value) p.onSubmit(v);
    };
    return (
      <input
        type="text"
        inputMode="decimal"
        autoFocus
        aria-label={p.label}
        data-testid={p.testId}
        data-typing="true"
        className={`${FIELD_CLASS} w-full min-w-0 flex-1 font-mono tabular-nums`}
        value={typing}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setTyping(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            done(true);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            done(false);
          }
        }}
        onBlur={() => done(true)}
      />
    );
  }

  return (
    <div
      role="spinbutton"
      tabIndex={p.disabled ? -1 : 0}
      aria-label={p.label}
      aria-valuenow={p.value}
      aria-disabled={p.disabled || undefined}
      data-testid={p.testId}
      title={p.disabled ? `${p.label} (read-only)` : `${p.label}: drag to change, click to type`}
      className={`${FIELD_CLASS} flex w-full min-w-0 flex-1 items-center font-mono tabular-nums select-none ${
        p.disabled ? 'cursor-not-allowed opacity-80' : 'cursor-ew-resize'
      }`}
      onPointerDown={(e) => {
        if (p.disabled || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        press.current = { x: e.clientX, start: p.value, dragging: false, id: e.pointerId };
      }}
      onPointerMove={(e) => {
        const pr = press.current;
        if (!pr || pr.id !== e.pointerId) return;
        const dx = e.clientX - pr.x;
        if (!pr.dragging) {
          if (Math.abs(dx) < SCRUB_THRESHOLD_PX) return;
          pr.dragging = true;
          p.onDragStart();
        }
        p.onDrag(scrubValue(pr.start, dx, p.step, { shift: e.shiftKey, alt: e.altKey }));
      }}
      onPointerUp={(e) => {
        const pr = press.current;
        if (!pr || pr.id !== e.pointerId) return;
        press.current = null;
        if (pr.dragging) p.onDragEnd();
        else setTyping(shown);
      }}
      onPointerCancel={() => {
        const pr = press.current;
        press.current = null;
        if (pr?.dragging) p.onDragCancel();
      }}
      // R412: the capture was taken away without a pointerup (window lost focus, ...): keep what
      // was done and close the transaction, as the gizmo does (after a pointerup: press is null)
      onLostPointerCapture={(e) => {
        const pr = press.current;
        if (!pr || pr.id !== e.pointerId) return;
        press.current = null;
        if (pr.dragging) p.onDragEnd();
      }}
      onKeyDown={(e) => {
        if (p.disabled) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          setTyping(shown);
        }
      }}
    >
      <span className="truncate">{shown}</span>
    </div>
  );
}
