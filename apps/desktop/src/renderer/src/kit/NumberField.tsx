/**
 * NumberField (SC03; kit part since TB7b, decision 0029 D7; Unity / Blender style): drag it left /
 * right to scrub the value (Shift x10, Alt x0.1; Escape during the drag puts the value back), click (or
 * Enter) to type a value (Enter / leaving the field commits, Escape cancels). The owner maps the
 * callbacks to ONE transaction per drag / per typed entry (the Inspector: scene-edits.ts; the
 * Timeline panel's detail row: a replace transaction of the timeline document).
 */
import { addEscapeClaim } from './escape-claims';
import { useEffect, useRef, useState } from 'react';
import { Spinbutton } from './Spinbutton';
import { TextField } from './TextField';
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
  /** Tooltip text; default "<label>: drag to change, click to type". */
  tip?: string;
  testId: string;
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
    const offClaim = addEscapeClaim(() => !!press.current?.dragging); // FX1: not a deselect
    return () => {
      offClaim();
      window.removeEventListener('keydown', onKey, true);
    };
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
      <TextField
        numeric
        autoFocus
        aria-label={p.label}
        data-testid={p.testId}
        data-typing="true"
        className="rr-number"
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

  const tip =
    p.tip ?? (p.disabled ? `${p.label} (read-only)` : `${p.label}: drag to change, click to type`);
  return (
    <Spinbutton
      aria-label={p.label}
      value={p.value}
      disabled={p.disabled}
      tip={tip}
      testId={p.testId}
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
      // was done and close the transaction, as the gizmo does (after a pointerup: press is null);
      // the owner may handle it otherwise (`onDragLost`: a record drag cancels, 0031 D6)
      onLostPointerCapture={(e) => {
        const pr = press.current;
        if (!pr || pr.id !== e.pointerId) return;
        press.current = null;
        if (pr.dragging) (p.onDragLost ?? p.onDragEnd)();
      }}
      onKeyDown={(e) => {
        if (p.disabled) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          setTyping(shown);
        }
      }}
    >
      {shown}
    </Spinbutton>
  );
}
