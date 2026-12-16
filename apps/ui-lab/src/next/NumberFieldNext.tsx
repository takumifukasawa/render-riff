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
 * UL2a5 (Tweeq keys, tweak-keys.ts): while dragging Shift = x10, Alt / Option = x0.1, Q = snap,
 * read mid-drag (window listeners during the drag only). The gauge's range grows by the key
 * decade and its marker moves with the key; a cap at the gauge's top (Shift) or bottom (Alt) shows
 * the key part; Q shows the snap ticks and a magnet glyph. Focused: ↑ ↓ = ±1 step, Shift = ± snap
 * interval, Alt / Option = ±0.1 step, Cmd+= (Ctrl+= off macOS) = expression mode.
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
  keyStepValue,
  pressMode,
  snapTo,
  dragExp,
  rebasesVertical,
  stepValue,
  tickGap,
  tidy,
  valueAtX,
  type NumberSpec,
  type PressMode,
} from './number-field-next-model';
import { detectPlatform, dragScale, keyNames, numberFocusKey, type HeldKeys } from './tweak-keys';
import { useDragKeys } from './use-drag-keys';
import { fieldStateAttrs, InvalidGlyph, type FieldStateProps } from './field-state';

const PLATFORM = detectPlatform();
const KEYS = keyNames(PLATFORM);

export type FieldPosition = 'single' | 'start' | 'mid' | 'end';

export type NumberFieldNextProps = FieldStateProps & {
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
};

type Press = {
  id: number;
  x: number;
  x0: number;
  y0: number;
  /** last pointer y, and the key part of the speed last applied (re-bases y0 on a release) */
  y: number;
  keyExp: number;
  dy: number;
  v: number;
  start: number;
  rect: { left: number; width: number };
  moved: boolean;
  mode: PressMode;
};

/** log10 of the drag speed (0 = x1), its key part (Shift +1 / Alt -1), Q, and how far the
 * pointer moved sideways */
type Drag = { exp: number; keyExp: number; snap: boolean; offset: number };

export function NumberFieldNext(p: NumberFieldNextProps) {
  const [typing, setTyping] = useState<string | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const press = useRef<Press | null>(null);
  const quickSnap = useRef(false);
  const { spec } = p;
  const shown = formatNumber(p.value, spec.precision);
  const name = p.axis ? `${p.label} ${p.axis}` : p.label;

  /** the drag's feedback and emitted value for the held keys (pr.v stays unsnapped) */
  const apply = (pr: Press, held: HeldKeys) => {
    const k = dragScale(held);
    if (rebasesVertical(pr.keyExp, k.exp)) {
      pr.y0 = pr.y;
      pr.dy = 0;
    }
    pr.keyExp = k.exp;
    const exp = dragExp(pr.dy, k.exp);
    const snapped = p.snap || k.snap ? snapTo(pr.v, spec.snap) : pr.v;
    p.onChange(clampValue(spec, tidy(snapped)));
    setDrag({ exp: exp === 0 ? 0 : exp, keyExp: k.exp, snap: k.snap, offset: pr.x - pr.x0 });
  };
  const keys = useDragKeys((held) => {
    const pr = press.current;
    if (pr?.moved) apply(pr, held);
  });

  const finishDrag = (e: PointerEvent<HTMLDivElement>) => {
    const pr = press.current;
    if (!pr || pr.id !== e.pointerId) return null;
    press.current = null;
    keys.end();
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
      y: e.clientY,
      keyExp: 0,
      dy: 0,
      v: p.value,
      start: p.value,
      rect,
      moved: false,
      mode: pressMode(spec, p.value, e.clientX, rect),
    };
    keys.begin(e, quickSnap.current ? ['q'] : []);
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
    pr.y = e.clientY;
    pr.dy = e.clientY - pr.y0;
    const held = keys.current();
    const exp = dragExp(pr.dy, dragScale(held).exp);
    pr.v = clampValue(spec, pr.v + (e.clientX - pr.x) * dragRate(spec, pr.rect.width, 10 ** exp));
    pr.x = e.clientX;
    apply(pr, held);
  };

  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const pr = finishDrag(e);
    if (pr && !pr.moved) setTyping(shown);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (p.disabled) return;
    const action = press.current?.moved ? null : numberFocusKey(e, PLATFORM);
    if (e.code === 'KeyQ' || e.key === 'q' || e.key === 'Q') {
      quickSnap.current = true;
    } else if (action?.kind === 'step') {
      e.preventDefault();
      p.onChange(keyStepValue(spec, p.value, action.dir, action.size));
    } else if (action?.kind === 'expression' || e.key === 'Enter') {
      e.preventDefault();
      setTyping(shown);
    } else if (e.key === 'Escape' && press.current?.moved) {
      // cancel the drag: back to the value it started from
      p.onChange(press.current.start);
      press.current = null;
      keys.end();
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
          className="lnf-input lfs"
          {...fieldStateAttrs({ invalid: p.invalid })}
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
        {p.invalid && <InvalidGlyph end />}
      </div>
    );
  }

  const bar = barGeometry(spec, p.value);
  const dragging = drag !== null;
  const snapping = p.snap || drag?.snap === true;
  const snapTicks: CSSProperties | undefined =
    snapping && hasRange(spec)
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
        className="lnf-box lfs"
        {...fieldStateAttrs(p)}
        aria-label={name}
        aria-valuenow={p.value}
        aria-valuemin={spec.min}
        aria-valuemax={spec.max}
        title={
          p.disabled
            ? `${name} (read-only)`
            : `${name}: drag, or click to type (dragging: Shift x10, ${KEYS.alt} x0.1, Q snap; ${KEYS.command}+= expression)`
        }
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={finishDrag}
        onLostPointerCapture={finishDrag}
        onKeyDown={onKeyDown}
        onKeyUp={(e) => {
          if (e.code === 'KeyQ' || e.key === 'q' || e.key === 'Q') quickSnap.current = false;
        }}
        onBlur={() => {
          quickSnap.current = false;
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
        {p.invalid && !p.disabled && !drag && <InvalidGlyph end />}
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
            <span
              className="lnf-speed"
              data-x1={drag.exp === 0 || undefined}
              data-key={drag.keyExp > 0 ? 'up' : drag.keyExp < 0 ? 'down' : undefined}
              data-fixed={drag.keyExp !== 0 || undefined}
            >
              <i style={{ top: `${gaugePos(drag.exp) * 100}%` }} />
            </span>
            {drag.snap && (
              <span className="lnf-snap-glyph">
                <SnapIcon />
              </span>
            )}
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
