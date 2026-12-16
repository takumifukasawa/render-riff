/**
 * UL2e: a 0..1 Knob like a MIDI controller's (styles: knob-next.css, `.lkn-*`; model:
 * knob-next-model.ts). A round knob with a 270° arc (7:30 to 4:30), the value arc in the accent
 * and a pointer line. Three ways to turn it, for comparison in the Inputs lab:
 * - `fader` (A): pressing shows a tall narrow fader beside the knob (a fixed overlay; no layout
 *   shift), placed so its value line is at the press: relative, the value does not jump. Drag up /
 *   down; the line and the knob's arc follow; release hides it.
 * - `plain` (B): vertical drag on the knob itself (the DAW way); a thin value bar shows in the
 *   knob only while dragging.
 * - `absolute` (C): the fader opens with its value line at the knob's centre; the value is where
 *   the pointer is on the fader. A click on the knob keeps it open; a click or drag on it sets the
 *   value at the pointer; an outside press or Escape closes it.
 * - `zoom` (D): pressing scales the knob itself up in place (a fixed overlay centred on it, ~100 ms,
 *   no fader, no gauge); only the arc, the value arc, the pointer and the number in its centre.
 *   Drag up / down as in B; release scales it back down. A and D open only after 3 px of travel
 *   or 150 ms held, so a double-click (reset) does not flash them.
 * Shared: Shift x10, Alt / Option x0.1, Q snap to 0.1 (read mid-drag), Ctrl holds the current
 * factor; moving sideways away from the press makes the drag finer (a gauge on the fader shows
 * the speed). Double-click resets to the default with a short animation; wheel ±0.01 (Shift ±0.1)
 * while hovered; ↑ ↓ when focused (Shift 0.1, Alt 0.001); Enter types a number or an expression
 * in x. No words on screen: the value shows as a number inside the fader and beside the knob on
 * hover / focus / drag.
 */
import { createPortal } from 'react-dom';
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type Ref,
} from 'react';
import { SCRUB_THRESHOLD_PX } from '../kit';
import { fieldStateAttrs, type FieldStateProps } from './field-state';
import {
  KNOB_PRESS_HOLD_MS,
  KNOB_PX_PER_RANGE,
  KNOB_RESET_MS,
  KNOB_SNAP,
  KNOB_ZOOM_MS,
  animateValue,
  arcPath,
  clamp01,
  dragValue,
  formatKnob,
  knobKeyStep,
  knobWheel,
  placeFader,
  placeZoom,
  polar,
  pressOpens,
  snapKnob,
  valueAtTrackY,
  valueToAngle,
  type FaderBox,
  type FaderPlacement,
  type ZoomPlacement,
} from './knob-next-model';
import {
  evalExpression,
  gaugePos,
  newSpeedState,
  speedAt,
  type SpeedState,
} from './number-field-next-model';
import { detectPlatform, dragScale, focusStepSize, keyNames, type HeldKeys } from './tweak-keys';
import { useDragKeys } from './use-drag-keys';
import './knob-next.css';

const KEYS = keyNames(detectPlatform());

export type KnobMode = 'fader' | 'plain' | 'absolute' | 'zoom';

export type KnobNextProps = FieldStateProps & {
  label: string;
  value: number;
  onChange: (v: number) => void;
  mode: KnobMode;
  /** the double-click reset value */
  defaultValue?: number;
  /** diameter: `row` = the control height (fits an 18 px row), `big` = 32 px */
  size?: 'row' | 'big';
};

/** The fader overlay's box (px); its track is the drag's full range, so x1 keeps the line under
 * the pointer. */
export const FADER_BOX: FaderBox = {
  width: 30,
  height: 18 + KNOB_PX_PER_RANGE + 8,
  trackTop: 18,
  trackH: KNOB_PX_PER_RANGE,
};

/** Sideways travel (px) from the press that does not change the speed (the fader is beside the
 * knob, so reaching it must not slow the drag); beyond it the speed rule's own dead zone and
 * decades apply. */
const SIDEWAYS_FREE_PX = 30;
const sidewaysY = (dx: number) => Math.max(0, Math.abs(dx) - SIDEWAYS_FREE_PX);

type Live = {
  id: number;
  x0: number;
  y0: number;
  /** last pointer y; the unsnapped value; the value at the press (Escape) */
  y: number;
  v: number;
  start: number;
  speed: SpeedState;
  moved: boolean;
  /** C: the value follows a (virtual) pointer on the track */
  absolute: boolean;
  /** viewport y of the track's top, and the virtual pointer (moves x factor) */
  trackTop: number;
  vy: number;
  /** the press started on the fader (C) */
  onFader: boolean;
};

type Drag = { exp: number; keyExp: number; snap: boolean; frozen: boolean };

export function KnobNext(p: KnobNextProps) {
  const def = p.defaultValue ?? 0.5;
  const knobRef = useRef<HTMLSpanElement>(null);
  const live = useRef<Live | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [fader, setFader] = useState<FaderPlacement | null>(null);
  /** D: the enlarged knob (`closing` while it scales back down) */
  const [zoom, setZoom] = useState<(ZoomPlacement & { closing: boolean }) | null>(null);
  /** A / D: the overlay that opens once the press becomes a drag (3 px, or held 150 ms) */
  const pending = useRef<{ fader?: FaderPlacement; zoom?: ZoomPlacement } | null>(null);
  const pressTimer = useRef<number | null>(null);
  const zoomTimer = useRef<number | null>(null);
  const pressAt = useRef(0);
  /** C: the fader stays open after a click on the knob */
  const [sticky, setSticky] = useState(false);
  const [typing, setTyping] = useState<string | null>(null);
  const anim = useRef<number | null>(null);
  const valueRef = useRef(p.value);
  const onChangeRef = useRef(p.onChange);
  useEffect(() => {
    valueRef.current = p.value;
    onChangeRef.current = p.onChange;
  });

  const stopAnim = () => {
    if (anim.current !== null) cancelAnimationFrame(anim.current);
    anim.current = null;
  };
  useEffect(() => stopAnim, []);

  const clearTimers = () => {
    if (pressTimer.current !== null) window.clearTimeout(pressTimer.current);
    if (zoomTimer.current !== null) window.clearTimeout(zoomTimer.current);
    pressTimer.current = zoomTimer.current = null;
  };
  useEffect(() => clearTimers, []);
  const openPending = () => {
    const q = pending.current;
    pending.current = null;
    if (!q) return;
    if (q.fader) setFader(q.fader);
    if (q.zoom) setZoom({ ...q.zoom, closing: false });
  };

  /** the feedback and the emitted value for the held keys (l.v stays unsnapped) */
  const apply = (l: Live, held: HeldKeys, x: number) => {
    const k = dragScale(held);
    const sp = speedAt(l.speed, sidewaysY(x - l.x0), k.exp, held.includes('control'));
    l.speed = sp.st;
    p.onChange(snapKnob(l.v, k.snap));
    setDrag({ exp: sp.exp, keyExp: k.exp, snap: k.snap, frozen: sp.frozen });
    return sp.exp;
  };
  const lastX = useRef(0);
  const keys = useDragKeys((held) => {
    const l = live.current;
    if (l?.moved) apply(l, held, lastX.current);
  });

  /** `animated`: D's enlarged knob scales back down first (not under reduced motion) */
  const close = (animated = false) => {
    clearTimers();
    pending.current = null;
    setFader(null);
    setSticky(false);
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    if (animated && zoom && !reduced) {
      setZoom({ ...zoom, closing: true });
      zoomTimer.current = window.setTimeout(() => setZoom(null), KNOB_ZOOM_MS);
    } else setZoom(null);
  };

  const begin = (e: PointerEvent<HTMLElement>, l: Omit<Live, 'id' | 'speed'>) => {
    stopAnim();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    live.current = { ...l, id: e.pointerId, speed: newSpeedState(0) };
    lastX.current = e.clientX;
    keys.begin(e);
  };

  const onKnobDown = (e: PointerEvent<HTMLSpanElement>) => {
    if (p.disabled || e.button !== 0 || typing !== null) return;
    e.currentTarget.focus();
    const r = e.currentTarget.getBoundingClientRect();
    const view = { width: window.innerWidth, height: window.innerHeight };
    let place: FaderPlacement | null = null;
    if (p.mode === 'fader') place = placeFader(r, p.value, e.clientY, FADER_BOX, view);
    else if (p.mode === 'absolute')
      place = placeFader(r, p.value, r.top + r.height / 2, FADER_BOX, view);
    clearTimers();
    pending.current = null;
    if (p.mode === 'absolute') setFader(place);
    else {
      // A / D: open after 3 px of travel or a 150 ms hold (a double-click never flashes it)
      if (p.mode === 'fader' && place) pending.current = { fader: place };
      if (p.mode === 'zoom') pending.current = { zoom: placeZoom(r, view) };
      pressAt.current = performance.now();
      pressTimer.current = window.setTimeout(() => {
        pressTimer.current = null;
        if (live.current) openPending();
      }, KNOB_PRESS_HOLD_MS);
    }
    begin(e, {
      x0: e.clientX,
      y0: e.clientY,
      y: e.clientY,
      v: p.value,
      start: p.value,
      moved: false,
      absolute: p.mode === 'absolute',
      trackTop: (place?.top ?? 0) + FADER_BOX.trackTop,
      vy: e.clientY,
      onFader: false,
    });
  };

  const onFaderDown = (e: PointerEvent<HTMLSpanElement>) => {
    if (p.disabled || e.button !== 0 || !fader) return;
    e.preventDefault();
    const trackTop = fader.top + FADER_BOX.trackTop;
    const v = valueAtTrackY(e.clientY, trackTop, FADER_BOX.trackH);
    begin(e, {
      x0: e.clientX,
      y0: e.clientY,
      y: e.clientY,
      v,
      start: p.value,
      moved: true,
      absolute: true,
      trackTop,
      vy: e.clientY,
      onFader: true,
    });
    p.onChange(v);
    setDrag({ exp: 0, keyExp: 0, snap: false, frozen: false });
  };

  const onMove = (e: PointerEvent<HTMLElement>) => {
    const l = live.current;
    if (!l || l.id !== e.pointerId) return;
    lastX.current = e.clientX;
    if (!l.moved) {
      if (Math.hypot(e.clientX - l.x0, e.clientY - l.y0) < SCRUB_THRESHOLD_PX) return;
      l.moved = true;
      if (
        pending.current &&
        pressOpens(
          Math.hypot(e.clientX - l.x0, e.clientY - l.y0),
          performance.now() - pressAt.current,
        )
      )
        openPending();
      // C: absolute from the first move (the value is where the pointer is on the track)
      if (l.absolute) l.vy = l.y;
    }
    const held = keys.current();
    const k = dragScale(held);
    const sp = speedAt(l.speed, sidewaysY(e.clientX - l.x0), k.exp, held.includes('control'));
    l.speed = sp.st;
    const dy = e.clientY - l.y;
    if (l.absolute) {
      l.vy += dy * 10 ** sp.exp;
      l.v = valueAtTrackY(l.vy, l.trackTop, FADER_BOX.trackH);
    } else {
      l.v = dragValue(l.v, dy, sp.exp);
    }
    l.y = e.clientY;
    apply(l, held, e.clientX);
  };

  const finish = (e: PointerEvent<HTMLElement>) => {
    const l = live.current;
    if (!l || l.id !== e.pointerId) return null;
    live.current = null;
    keys.end();
    setDrag(null);
    return l;
  };

  const onUp = (e: PointerEvent<HTMLElement>) => {
    const l = finish(e);
    if (!l) return;
    // C: a click on the knob keeps the fader open for a click / drag on it
    if (p.mode === 'absolute' && !l.moved && !l.onFader) setSticky(true);
    else close(true);
  };

  const onCancel = (e: PointerEvent<HTMLElement>) => {
    if (finish(e)) close(true);
  };

  // C: an outside press closes the sticky fader
  const faderRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!sticky) return;
    const down = (e: Event) => {
      const t = e.target as Node;
      if (knobRef.current?.contains(t) || faderRef.current?.contains(t)) return;
      setSticky(false);
      setFader(null);
    };
    window.addEventListener('pointerdown', down, true);
    return () => window.removeEventListener('pointerdown', down, true);
  }, [sticky]);

  // wheel while hovered (non-passive, so the page does not scroll)
  const disabled = p.disabled === true;
  useEffect(() => {
    const el = knobRef.current;
    if (!el || disabled) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      stopAnim();
      const v = knobWheel(valueRef.current, e.deltaY, e.deltaX, e.shiftKey);
      if (v !== valueRef.current) onChangeRef.current(v);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [disabled]);

  const reset = () => {
    if (p.disabled) return;
    stopAnim();
    close();
    const from = p.value;
    const t0 = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / KNOB_RESET_MS);
      onChangeRef.current(animateValue(from, def, t));
      anim.current = t < 1 ? requestAnimationFrame(step) : null;
    };
    anim.current = requestAnimationFrame(step);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLSpanElement>) => {
    if (p.disabled) return;
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      stopAnim();
      p.onChange(knobKeyStep(p.value, e.key === 'ArrowUp' ? 1 : -1, focusStepSize(e)));
    } else if (e.key === 'Enter' && !live.current) {
      e.preventDefault();
      close();
      setTyping(formatKnob(p.value));
    } else if (e.key === 'Escape') {
      const l = live.current;
      if (l?.moved) {
        p.onChange(l.start);
        live.current = null;
        keys.end();
        setDrag(null);
      }
      close();
    }
  };

  const angle = valueToAngle(p.value);
  const dragging = drag !== null;
  const tip = p.disabled
    ? `${p.label} (read-only)`
    : `${p.label}: drag up / down, double-click resets, Enter types (dragging: Shift x10, ${KEYS.alt} x0.1, Q snap)`;
  const pointer = { a: polar(angle, 10), b: polar(angle, 30) };

  return (
    <span
      className="lkn"
      data-size={p.size ?? 'row'}
      data-mode={p.mode}
      data-dragging={dragging || undefined}
      data-open={fader !== null || zoom !== null || undefined}
    >
      <span
        ref={knobRef}
        role="slider"
        tabIndex={p.disabled ? -1 : 0}
        className="lkn-knob lfs"
        {...fieldStateAttrs(p)}
        aria-label={p.label}
        aria-valuemin={0}
        aria-valuemax={1}
        aria-valuenow={p.value}
        aria-valuetext={formatKnob(p.value)}
        aria-orientation="vertical"
        title={tip}
        onPointerDown={onKnobDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onCancel}
        onLostPointerCapture={onCancel}
        onDoubleClick={reset}
        onKeyDown={onKeyDown}
      >
        <svg viewBox="-50 -50 100 100" aria-hidden="true">
          <circle className="lkn-body" r="33" />
          <path className="lkn-track" d={arcPath(42, -135, 135)} />
          <path className="lkn-value" d={arcPath(42, -135, angle)} />
          {p.mode === 'plain' && dragging ? (
            <>
              <rect className="lkn-bar-bg" x="-4" y="-22" width="8" height="44" rx="2" />
              <rect
                className="lkn-bar"
                x="-4"
                y={22 - 44 * clamp01(p.value)}
                width="8"
                height={44 * clamp01(p.value)}
                rx="2"
              />
            </>
          ) : (
            <line
              className="lkn-pointer"
              x1={pointer.a.x}
              y1={pointer.a.y}
              x2={pointer.b.x}
              y2={pointer.b.y}
            />
          )}
        </svg>
      </span>
      {typing !== null ? (
        <span className="lkn-typing">
          <span className="lkn-fx" aria-hidden="true">
            ƒ
          </span>
          <input
            className="lkn-input"
            autoFocus
            aria-label={p.label}
            title={`${p.label}: a number from 0 to 1 or an expression in x`}
            spellCheck={false}
            autoComplete="off"
            value={typing}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setTyping(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === 'Escape') {
                const v = e.key === 'Enter' ? evalExpression(typing, p.value) : null;
                setTyping(null);
                if (v !== null) p.onChange(clamp01(v));
                knobRef.current?.focus();
              }
            }}
            onBlur={() => {
              const v = evalExpression(typing, p.value);
              setTyping(null);
              if (v !== null) p.onChange(clamp01(v));
            }}
          />
        </span>
      ) : (
        <span className="lkn-readout" aria-hidden="true">
          {formatKnob(p.value)}
        </span>
      )}
      {zoom &&
        createPortal(
          <KnobZoom place={zoom} value={p.value} closing={zoom.closing} />,
          document.body,
        )}
      {fader && (
        <KnobFader
          boxRef={faderRef}
          place={fader}
          value={p.value}
          defaultValue={def}
          drag={drag}
          absolute={p.mode === 'absolute'}
          handlers={
            p.mode === 'absolute'
              ? {
                  onPointerDown: onFaderDown,
                  onPointerMove: onMove,
                  onPointerUp: onUp,
                  onPointerCancel: onCancel,
                  onLostPointerCapture: onCancel,
                }
              : undefined
          }
        />
      )}
    </span>
  );
}

/** D's enlarged knob: a fixed overlay on the knob (portaled, so no ancestor clips or shifts it),
 * scaling from the knob's size around its centre; the arc, the value arc, the pointer and the
 * number in its centre, nothing else. */
function KnobZoom(p: { place: ZoomPlacement; value: number; closing: boolean }) {
  const angle = valueToAngle(p.value);
  const a = polar(angle, 20);
  const b = polar(angle, 33);
  const style = {
    left: p.place.left,
    top: p.place.top,
    width: p.place.size,
    height: p.place.size,
    transformOrigin: `${p.place.originX}px ${p.place.originY}px`,
    '--lkn-zoom-from': p.place.scale,
    '--lkn-zoom-ms': `${KNOB_ZOOM_MS}ms`,
  } as CSSProperties;
  return (
    <span
      className="lkn-zoom lab-next"
      data-closing={p.closing || undefined}
      style={style}
      aria-hidden="true"
    >
      <svg viewBox="-50 -50 100 100">
        <circle className="lkn-body" r="33" />
        <path className="lkn-track" d={arcPath(42, -135, 135)} />
        <path className="lkn-value" d={arcPath(42, -135, angle)} />
        <line className="lkn-pointer" x1={a.x} y1={a.y} x2={b.x} y2={b.y} />
        <text className="lkn-zoom-num" y="1" textAnchor="middle" dominantBaseline="central">
          {formatKnob(p.value)}
        </text>
      </svg>
    </span>
  );
}

type FaderHandlers = {
  onPointerDown: (e: PointerEvent<HTMLSpanElement>) => void;
  onPointerMove: (e: PointerEvent<HTMLSpanElement>) => void;
  onPointerUp: (e: PointerEvent<HTMLSpanElement>) => void;
  onPointerCancel: (e: PointerEvent<HTMLSpanElement>) => void;
  onLostPointerCapture: (e: PointerEvent<HTMLSpanElement>) => void;
};

const pct = (v: number) => `${(1 - clamp01(v)) * 100}%`;

/** The fader overlay: readout, a track with a fill from 0, marks at 0 / 0.5 / 1 (left), the
 * default as a notch (right), the value line, Q's snap ticks and a speed gauge (right edge). */
function KnobFader({
  boxRef,
  ...p
}: {
  boxRef: Ref<HTMLSpanElement>;
  place: FaderPlacement;
  value: number;
  defaultValue: number;
  drag: Drag | null;
  absolute: boolean;
  handlers?: FaderHandlers;
}) {
  const box: CSSProperties = {
    left: p.place.left,
    top: p.place.top,
    width: FADER_BOX.width,
    height: FADER_BOX.height,
  };
  const track: CSSProperties = { top: FADER_BOX.trackTop, height: FADER_BOX.trackH };
  const d = p.drag;
  return (
    <span
      ref={boxRef}
      className="lkn-fader"
      aria-hidden="true"
      data-side={p.place.side}
      data-absolute={p.absolute || undefined}
      style={box}
      {...p.handlers}
    >
      <span className="lkn-fader-readout">{formatKnob(p.value)}</span>
      <span className="lkn-fader-track" style={track}>
        <span className="lkn-fader-fill" style={{ top: pct(p.value) }} />
        {d?.snap && (
          <span className="lkn-fader-snap" style={{ backgroundSize: `100% ${KNOB_SNAP * 100}%` }} />
        )}
        {[0, 0.5, 1].map((m) => (
          <i key={m} className="lkn-fader-mark" style={{ top: pct(m) }} />
        ))}
        <i className="lkn-fader-default" style={{ top: pct(p.defaultValue) }} />
        <i className="lkn-fader-line" style={{ top: pct(p.value) }} />
      </span>
      {d && (
        <span
          className="lkn-fader-speed"
          data-x1={d.exp === 0 || undefined}
          data-key={d.keyExp > 0 ? 'up' : d.keyExp < 0 ? 'down' : undefined}
          data-locked={d.frozen || undefined}
          style={track}
        >
          <i style={{ top: `${gaugePos(d.exp) * 100}%` }} />
        </span>
      )}
    </span>
  );
}
