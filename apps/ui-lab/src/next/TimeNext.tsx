/**
 * UL2d: the time inputs of the Inputs lab (styles: time-next.css, `.ltc-*` / `.ltf-*`), after
 * Tweeq's InputTime (paper Figures 14 and 1c). The value is whole frames at a frame rate
 * (time-next-model.ts). Non-verbal cues only; the names and keys go to aria-label / title.
 * - A `TimecodeNext`: HH:MM:SS:FF in tabular digits. Hover lights the segment under the pointer;
 *   a sideways drag on a segment changes that unit (NumberFieldNext's vertical speed rule and
 *   Shift x10 / Alt x0.1, use-scrub.ts). Mid-drag H / M / S / F pick the unit (it stays picked) and
 *   Q changes only the selected unit's digits (no carry; the other segments dim). A click types
 *   (a timecode, frames "855f" or seconds "1.5s"); right-click switches SMPTE <-> frames; Escape
 *   during a drag restores.
 * - B `FramesNext`: "855F" in a NumberFieldNext (integers, Q / Shift+↑ snap = one second) with a
 *   small SMPTE readout inside the field on hover / focus.
 * - C: A plus a clock overlay while dragging: a small dial in a popover (kept in the viewport,
 *   position: fixed, so nothing moves) with the hands; the selected unit's hand is the accent.
 */
import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { Tabs } from '../kit';
import { placePopover } from './color-next-model';
import { fieldStateAttrs, InvalidGlyph, type FieldStateProps } from './field-state';
import { NumberFieldNext } from './NumberFieldNext';
import { tickGap, type NumberSpec } from './number-field-next-model';
import {
  FRAME_RATES,
  formatTime,
  formatTimecode,
  handTurns,
  nearestIndex,
  parseTime,
  retime,
  shiftUnit,
  TIME_UNITS,
  timecodeSegments,
  UNIT_STEP_PX,
  type FrameRate,
  type TimeDisplay,
  type TimeValue,
} from './time-next-model';
import { detectPlatform, heldTimeUnit, keyNames, type HeldKeys, type TimeUnit } from './tweak-keys';
import { useScrub } from './use-scrub';

const KEYS = keyNames(detectPlatform());

export type TimeNextProps = FieldStateProps & {
  label: string;
  value: TimeValue;
  onChange: (v: TimeValue) => void;
  inRow?: boolean;
};

/** The frame rate picker of a card (24 / 30 / 60); the time stays the same. */
function RatePicker({ p }: { p: TimeNextProps }) {
  if (p.inRow) return null;
  return (
    <div className="ltc-rate">
      <Tabs
        tabs={FRAME_RATES.map((r) => ({ id: String(r), label: String(r) }))}
        value={String(p.value.fps)}
        onChange={(id) => p.onChange(retime(p.value, Number(id) as FrameRate))}
        aria-label={`${p.label}: frame rate`}
        variant="strip"
      />
    </div>
  );
}

type Live = {
  unit: TimeUnit;
  /** the value the current unit / carry started from, and the steps (fractional) since */
  base: number;
  acc: number;
  carry: boolean;
  start: number;
};

function ClockIcon() {
  return (
    <svg className="ltc-icon" viewBox="0 0 12 12" aria-hidden="true">
      <circle cx="6" cy="6" r="4.6" />
      <path d="M6 3.4V6l1.8 1.2" />
    </svg>
  );
}

export function TimecodeNext(p: TimeNextProps & { clock?: boolean }) {
  const { frames, fps } = p.value;
  const [display, setDisplay] = useState<TimeDisplay>('smpte');
  const [typing, setTyping] = useState<string | null>(null);
  const [badText, setBadText] = useState(false);
  const [picked, setActive] = useState<{ unit: TimeUnit; carry: boolean } | null>(null);
  const live = useRef<Live | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const segs = useRef<(HTMLSpanElement | null)[]>([]);

  const emit = (f: number) => {
    if (f !== p.value.frames) p.onChange({ fps, frames: f });
  };
  /** the unit or carry changed mid-drag: go on from the value shown now */
  const pick = (l: Live, unit: TimeUnit, carry: boolean) => {
    if (unit === l.unit && carry === l.carry) return;
    l.base = shiftUnit(l.base, fps, l.unit, Math.trunc(l.acc), l.carry);
    l.acc = 0;
    l.unit = unit;
    l.carry = carry;
    setActive({ unit, carry });
  };
  const keyed = (held: HeldKeys, snap: boolean) => {
    const l = live.current;
    if (!l) return;
    pick(l, display === 'frames' ? 'frame' : (heldTimeUnit(held) ?? l.unit), !snap);
  };

  const unitAt = (e: { clientX: number; target: EventTarget }): TimeUnit => {
    if (display === 'frames') return 'frame';
    const hit = (e.target as Element).closest?.('[data-unit]')?.getAttribute('data-unit');
    if (hit) return hit as TimeUnit;
    const centres = segs.current.map((s) => {
      const r = s?.getBoundingClientRect();
      return r ? r.left + r.width / 2 : 0;
    });
    return TIME_UNITS[Math.max(0, nearestIndex(e.clientX, centres))]!;
  };

  const scrub = useScrub(
    {
      onPress: (e) => {
        setActive(null);
        live.current = {
          unit: unitAt(e),
          base: frames,
          acc: 0,
          carry: true,
          start: frames,
        };
      },
      onDragStart: () => {
        const l = live.current;
        if (l) setActive({ unit: l.unit, carry: l.carry });
      },
      onMove: (m) => {
        const l = live.current;
        if (!l) return;
        keyed(m.held, m.snap);
        l.acc += (m.dx * 10 ** m.exp) / UNIT_STEP_PX;
        emit(shiftUnit(l.base, fps, l.unit, Math.trunc(l.acc), l.carry));
      },
      onKeys: ({ held, snap }) => keyed(held, snap),
      onClick: () => {
        live.current = null;
        setBadText(false);
        setTyping(formatTime(frames, fps, display));
      },
    },
    { disabled: p.disabled },
  );
  const dragging = scrub.drag !== null;
  const active = dragging ? picked : null;

  const name = p.label;
  const units = display === 'smpte' ? TIME_UNITS : (['frame'] as const);
  const texts =
    display === 'smpte' ? timecodeSegments(frames, fps) : [formatTime(frames, fps, display)];

  const field =
    typing !== null ? (
      <div className="ltc ltc-typing">
        <ClockIcon />
        <input
          className="ltc-input lfs"
          {...fieldStateAttrs({ invalid: p.invalid || badText })}
          autoFocus
          aria-label={name}
          title={`${name}: HH:MM:SS:FF, frames (855f) or seconds (1.5s)`}
          spellCheck={false}
          autoComplete="off"
          value={typing}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => {
            setTyping(e.target.value);
            setBadText(false);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setTyping(null);
            if (e.key !== 'Enter') return;
            const f = parseTime(typing, fps);
            if (f === null) return setBadText(true);
            setTyping(null);
            emit(f);
          }}
          onBlur={() => {
            const f = parseTime(typing, fps);
            setTyping(null);
            if (f !== null) emit(f);
          }}
        />
        {p.invalid && <InvalidGlyph end />}
      </div>
    ) : (
      <div
        ref={box}
        role="spinbutton"
        tabIndex={p.disabled ? -1 : 0}
        className="ltc lfs"
        {...fieldStateAttrs(p)}
        aria-label={name}
        aria-valuenow={frames}
        aria-valuetext={formatTimecode(frames, fps)}
        title={
          p.disabled
            ? `${name} (read-only)`
            : `${name}: drag a unit sideways, click to type, right-click = timecode / frames (dragging: H M S F unit, Q this unit only, Shift x10, ${KEYS.alt} x0.1)`
        }
        data-display={display}
        data-dragging={dragging || undefined}
        data-only-unit={(active && !active.carry) || undefined}
        {...scrub.handlers}
        onContextMenu={(e) => {
          e.preventDefault();
          if (!p.disabled) setDisplay((d) => (d === 'smpte' ? 'frames' : 'smpte'));
        }}
        onKeyDown={(e) => {
          if (p.disabled) return;
          if (e.key === 'Escape' && scrub.cancel()) {
            const l = live.current;
            live.current = null;
            if (l) emit(l.start);
          } else if (e.key === 'Enter' && !dragging) {
            e.preventDefault();
            setTyping(formatTime(frames, fps, display));
          }
        }}
      >
        <ClockIcon />
        <span className="ltc-digits">
          {units.map((u, i) => (
            <span key={u} className="ltc-part">
              {i > 0 && <span className="ltc-sep">:</span>}
              <span
                ref={(el) => {
                  segs.current[i] = el;
                }}
                className="ltc-seg"
                data-unit={u}
                data-active={active?.unit === u || undefined}
              >
                {texts[i]}
              </span>
            </span>
          ))}
        </span>
        {p.invalid && !p.disabled && !dragging && <InvalidGlyph end />}
        {scrub.drag && (
          <span
            className="ltc-ticks"
            data-x1={scrub.drag.exp === 0 || undefined}
            style={
              {
                '--lnf-gap': `${tickGap(scrub.drag.exp)}px`,
                backgroundPosition: `${scrub.drag.offset}px 0`,
              } as CSSProperties
            }
          />
        )}
        {p.clock && scrub.drag && active && (
          <ClockOverlay anchor={box} frames={frames} fps={fps} unit={active.unit} />
        )}
      </div>
    );

  return (
    <div className="ltc-wrap">
      {field}
      <RatePicker p={p} />
    </div>
  );
}

const HAND_LENGTH: Record<TimeUnit, number> = { hour: 22, minute: 32, second: 38, frame: 30 };
const CLOCK_SIZE = 72;

/** C's overlay: a dial with a hand per unit; the selected unit's hand and arc are the accent. */
function ClockOverlay(p: {
  anchor: RefObject<HTMLDivElement | null>;
  frames: number;
  fps: number;
  unit: TimeUnit;
}) {
  const el = useRef<HTMLSpanElement>(null);
  // placed once per drag, on the DOM (no re-render): centred on the field, below it, or above it
  // near the bottom of the viewport
  useLayoutEffect(() => {
    const a = p.anchor.current?.getBoundingClientRect();
    const c = el.current;
    if (!a || !c) return;
    const centred = {
      left: a.left + a.width / 2 - CLOCK_SIZE / 2,
      top: a.top,
      width: 0,
      height: a.height,
    };
    const pos = placePopover(
      centred,
      { width: CLOCK_SIZE, height: CLOCK_SIZE },
      { width: window.innerWidth, height: window.innerHeight },
    );
    c.style.left = `${pos.left}px`;
    c.style.top = `${pos.top}px`;
    c.style.visibility = 'visible';
  }, [p.anchor]);
  const turns = handTurns(p.frames, p.fps, p.unit);
  const arc = (t: number) => {
    const a = t * 2 * Math.PI;
    return { x: Math.sin(a) * 40, y: -Math.cos(a) * 40 };
  };
  const end = arc(turns);
  return (
    <span
      className="ltc-clock"
      aria-hidden="true"
      data-unit={p.unit}
      ref={el}
      style={{ visibility: 'hidden' }}
    >
      <svg viewBox="-50 -50 100 100">
        <circle className="ltc-dial" r="46" />
        {turns > 0 && (
          <path
            className="ltc-arc"
            d={`M0 0L0 -40A40 40 0 ${turns > 0.5 ? 1 : 0} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}Z`}
          />
        )}
        {Array.from({ length: 12 }, (_, i) => (
          <line
            key={i}
            className="ltc-mark"
            y1="-46"
            y2={i % 3 === 0 ? -38 : -42}
            transform={`rotate(${i * 30})`}
          />
        ))}
        {TIME_UNITS.map((u) => (
          <line
            key={u}
            className="ltc-hand"
            data-active={u === p.unit || undefined}
            y2={-HAND_LENGTH[u]}
            transform={`rotate(${handTurns(p.frames, p.fps, u) * 360})`}
          />
        ))}
        <circle className="ltc-hub" r="3" />
      </svg>
    </span>
  );
}

/** B: frames in a NumberFieldNext with a small SMPTE readout inside on hover / focus. */
export function FramesNext(p: TimeNextProps) {
  const { frames, fps } = p.value;
  const spec: NumberSpec = { min: 0, step: 1, snap: fps, precision: 0, unit: 'F' };
  return (
    <div className="ltc-wrap">
      <div className="ltf">
        <NumberFieldNext
          label={p.label}
          value={frames}
          spec={spec}
          onChange={(v) => p.onChange({ fps, frames: Math.max(0, Math.round(v)) })}
          disabled={p.disabled}
          invalid={p.invalid}
        />
        <span className="ltf-smpte" aria-hidden="true">
          {formatTimecode(frames, fps)}
        </span>
      </div>
      <RatePicker p={p} />
    </div>
  );
}
