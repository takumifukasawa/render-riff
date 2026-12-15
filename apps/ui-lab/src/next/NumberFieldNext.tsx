/**
 * UL1: the NumberField prototype in the target look (styles: next.css, `.lnf-*`). The hints are
 * visual only (no words on screen; words go to aria-label / title):
 * - hover: ◂ ▸ step buttons at both ends;
 * - drag (UL1c: all inside the field's own box, nothing outside; UL1e: continuous speed): moving
 *   the pointer up / down from the press makes the drag faster / slower (one decade per 40 px
 *   beyond a 6 px dead zone, x0.01..x100; model speedExp). A tick strip along the bottom edge whose
 *   spacing follows the speed (denser = faster) slides with the drag, and a thin gauge at the right
 *   end shows log10(speed) with a marker (centre notch = x1, top = x100, bottom = x0.01);
 * - a press away from the value line of a ranged field jumps to the pointer;
 * - a click without moving = typing, with a leading ƒ (expressions in `x`);
 * - snap: the owner's magnet button (`snap`), or Q held while dragging; snap ticks on a bar.
 * Shift / Alt / Q / ↑ ↓ are shortcuts for the same operations, never the only way.
 */
import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { formatNumber, SCRUB_THRESHOLD_PX } from '../kit';
import {
  barGeometry,
  clampValue,
  dragRate,
  evalExpression,
  gaugePos,
  hasRange,
  pressMode,
  snapTo,
  speedExp,
  stepValue,
  tickGap,
  tidy,
  valueAtX,
  type NumberSpec,
  type PressMode,
} from './number-field-next-model';

export type FieldPosition = 'single' | 'start' | 'mid' | 'end';

export type NumberFieldNextProps = {
  /** Accessible name ("Position X"). */
  label: string;
  value: number;
  spec: NumberSpec;
  onChange: (v: number) => void;
  /** The owner's snap button is on. */
  snap?: boolean;
  /** A short dim glyph inside the field on the left (an axis "X"). */
  axis?: string;
  /** Joined fields of a vector: which corners are round. */
  position?: FieldPosition;
  disabled?: boolean;
};

type Press = {
  id: number;
  x: number;
  x0: number;
  y0: number;
  v: number;
  start: number;
  rect: { left: number; width: number };
  moved: boolean;
  mode: PressMode;
};

/** log10 of the drag speed (0 = x1) and how far the pointer moved sideways */
type Drag = { exp: number; offset: number };

export function NumberFieldNext(p: NumberFieldNextProps) {
  const [typing, setTyping] = useState<string | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const press = useRef<Press | null>(null);
  const quickSnap = useRef(false);
  const { spec } = p;
  const shown = formatNumber(p.value, spec.precision);
  const name = p.axis ? `${p.label} ${p.axis}` : p.label;

  const finishDrag = (e: PointerEvent<HTMLDivElement>) => {
    const pr = press.current;
    if (!pr || pr.id !== e.pointerId) return null;
    press.current = null;
    setDrag(null);
    return pr;
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (p.disabled || e.button !== 0) return;
    const el = e.currentTarget;
    el.focus();
    el.setPointerCapture?.(e.pointerId);
    const r = el.getBoundingClientRect();
    const rect = { left: r.left, width: r.width };
    press.current = {
      id: e.pointerId,
      x: e.clientX,
      x0: e.clientX,
      y0: e.clientY,
      v: p.value,
      start: p.value,
      rect,
      moved: false,
      mode: pressMode(spec, p.value, e.clientX, rect),
    };
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const pr = press.current;
    if (!pr || pr.id !== e.pointerId) return;
    if (!pr.moved) {
      if (Math.abs(e.clientX - pr.x0) < SCRUB_THRESHOLD_PX) return;
      pr.moved = true;
      if (pr.mode === 'absolute') {
        pr.v = valueAtX(spec, e.clientX, pr.rect) ?? pr.v;
        pr.x = e.clientX;
      }
    }
    const exp = speedExp(e.clientY - pr.y0, { shift: e.shiftKey, alt: e.altKey });
    pr.v = clampValue(spec, pr.v + (e.clientX - pr.x) * dragRate(spec, pr.rect.width, 10 ** exp));
    pr.x = e.clientX;
    const snapped = p.snap || quickSnap.current ? snapTo(pr.v, spec.snap) : pr.v;
    p.onChange(clampValue(spec, tidy(snapped)));
    setDrag({ exp, offset: pr.x - pr.x0 });
  };

  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const pr = finishDrag(e);
    if (pr && !pr.moved) setTyping(shown);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (p.disabled) return;
    if (e.key === 'q' || e.key === 'Q') {
      quickSnap.current = true;
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const n = (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : e.altKey ? 0.1 : 1);
      p.onChange(stepValue(spec, p.value, n));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      setTyping(shown);
    } else if (e.key === 'Escape' && press.current?.moved) {
      // cancel the drag: back to the value it started from
      p.onChange(press.current.start);
      press.current = null;
      setDrag(null);
    }
  };

  const radius = `lnf lnf-${p.position ?? 'single'}`;

  if (typing !== null) {
    const done = (commit: boolean) => {
      const v = commit ? evalExpression(typing, p.value) : null;
      setTyping(null);
      if (v !== null) p.onChange(clampValue(spec, v));
    };
    return (
      <div className={radius} data-typing="true">
        <span className="lnf-fx" aria-hidden="true">
          ƒ
        </span>
        <input
          className="lnf-input"
          autoFocus
          aria-label={name}
          title={`${name}: a number or an expression in x`}
          spellCheck={false}
          autoComplete="off"
          value={typing}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setTyping(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') done(true);
            else if (e.key === 'Escape') done(false);
          }}
          onBlur={() => done(true)}
        />
      </div>
    );
  }

  const bar = barGeometry(spec, p.value);
  const dragging = drag !== null;
  const snapTicks: CSSProperties | undefined =
    p.snap && hasRange(spec)
      ? { backgroundSize: `${(spec.snap / (spec.max - spec.min)) * 100}% 100%` }
      : undefined;

  return (
    <div className={radius} data-dragging={dragging || undefined} aria-disabled={p.disabled}>
      {!p.disabled && (
        <>
          <button
            type="button"
            className="lnf-step"
            data-side="dec"
            tabIndex={-1}
            aria-label={`${name}: decrease`}
            title={`${name}: decrease`}
            onClick={() => p.onChange(stepValue(spec, p.value, -1))}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M16 4L6 12l10 8z" />
            </svg>
          </button>
          <button
            type="button"
            className="lnf-step"
            data-side="inc"
            tabIndex={-1}
            aria-label={`${name}: increase`}
            title={`${name}: increase`}
            onClick={() => p.onChange(stepValue(spec, p.value, 1))}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M8 4l10 8-10 8z" />
            </svg>
          </button>
        </>
      )}
      <div
        role="spinbutton"
        tabIndex={p.disabled ? -1 : 0}
        className="lnf-box"
        aria-label={name}
        aria-valuenow={p.value}
        aria-valuemin={spec.min}
        aria-valuemax={spec.max}
        aria-disabled={p.disabled || undefined}
        title={p.disabled ? `${name} (read-only)` : `${name}: drag, or click to type`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={finishDrag}
        onLostPointerCapture={finishDrag}
        onKeyDown={onKeyDown}
        onKeyUp={(e) => {
          if (e.key === 'q' || e.key === 'Q') quickSnap.current = false;
        }}
      >
        {bar && (
          <>
            <span className="lnf-bar" style={{ left: `${bar.left}%`, width: `${bar.width}%` }} />
            {bar.showZero && <span className="lnf-zero" style={{ left: `${bar.zeroPct}%` }} />}
            {snapTicks && <span className="lnf-snap-ticks" style={snapTicks} />}
            <span className="lnf-line" style={{ left: `${bar.valuePct}%` }} />
          </>
        )}
        <span className="lnf-text">
          {p.axis && <span className="lnf-axis">{p.axis}</span>}
          {shown}
          {spec.unit && <span className="lnf-unit">{spec.unit}</span>}
        </span>
        {drag && (
          <>
            <span
              className="lnf-ticks"
              data-x1={drag.exp === 0 || undefined}
              style={
                {
                  '--lnf-gap': `${tickGap(drag.exp)}px`,
                  backgroundPosition: `${drag.offset}px 0`,
                } as CSSProperties
              }
            />
            <span className="lnf-speed" data-x1={drag.exp === 0 || undefined}>
              <i style={{ top: `${gaugePos(drag.exp) * 100}%` }} />
            </span>
          </>
        )}
      </div>
    </div>
  );
}

/** The magnet button: snap On / Off for the fields of a panel (icon only; the name is the tip). */
export function SnapIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      aria-hidden="true"
    >
      <path d="M6 3v8a6 6 0 0 0 12 0V3M6 8h4M14 8h4" />
    </svg>
  );
}
