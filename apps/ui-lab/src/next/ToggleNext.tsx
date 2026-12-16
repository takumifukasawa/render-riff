/**
 * UL2d: the On / Off inputs of the Inputs lab (styles: toggle-next.css, `.ltg-*`), after Tweeq's
 * InputSwitch / InputCheckbox (paper Figure 13). Non-verbal cues only (knob position, fill, a short
 * highlight of the rows a stroke sweeps); the names go to aria-label / title.
 * - A switch (track + knob) and B checkbox: a press and release toggles; a sideways drag sets the
 *   value by direction (right = on, left = off), back and forth until the release; the switch's
 *   knob follows the pointer and snaps to its end on release.
 * - C flat button (Ableton-like square, accent fill when on, an icon inside): a press and release
 *   toggles.
 * - All three: T Y 1 P = on, F N 0 M = off when focused (tweak-keys CHECKBOX_KEYS); Space / Enter
 *   toggle. In a column (`ToggleStrokeNext`) a vertical drag from one toggle across the rows above or
 *   below sets them all to the state the first one took (DAW stroke); moving back un-sets the rows
 *   left behind.
 */
import {
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { SCRUB_THRESHOLD_PX } from '../kit';
import { fieldStateAttrs, InvalidGlyph, type FieldStateProps } from './field-state';
import {
  applyStroke,
  gestureAxis,
  inStroke,
  knobPos,
  rowAtY,
  strokeRange,
  swipeState,
} from './toggle-next-model';
import { checkboxKey } from './tweak-keys';

export type ToggleLook = 'switch' | 'checkbox' | 'button';

/** A toggle's part in a stroke column: the column sets the rows by the pointer's y. */
export type StrokeRow = {
  begin: (state: boolean) => void;
  move: (clientY: number) => void;
  end: () => void;
};

export type ToggleNextProps = FieldStateProps & {
  label: string;
  value: boolean;
  onChange: (v: boolean) => void;
  inRow?: boolean;
  stroke?: StrokeRow;
};

type Press = {
  id: number;
  x0: number;
  y0: number;
  start: boolean;
  top: number;
  bottom: number;
  travel: number;
  axis: 'x' | 'y' | null;
  stroking: boolean;
};

const KEY_TIP = 'T Y 1 P on, F N 0 M off';

function useToggleGesture(p: ToggleNextProps, swipe: boolean) {
  const press = useRef<Press | null>(null);
  /** the knob's place while a swipe moves it (0..1), else null (it sits at the value's end) */
  const [knob, setKnob] = useState<number | null>(null);

  const finish = (e: PointerEvent<HTMLElement>) => {
    const pr = press.current;
    if (!pr || pr.id !== e.pointerId) return null;
    press.current = null;
    setKnob(null);
    if (pr.stroking) p.stroke?.end();
    return pr;
  };
  const beginStroke = (pr: Press, state: boolean) => {
    if (pr.stroking || !p.stroke) return;
    pr.stroking = true;
    setKnob(null);
    p.stroke.begin(state);
  };

  return {
    knob,
    handlers: {
      onPointerDown(e: PointerEvent<HTMLElement>) {
        if (p.disabled || e.button !== 0) return;
        const el = e.currentTarget;
        el.focus();
        el.setPointerCapture?.(e.pointerId);
        const r = el.getBoundingClientRect();
        press.current = {
          id: e.pointerId,
          x0: e.clientX,
          y0: e.clientY,
          start: p.value,
          top: r.top,
          bottom: r.bottom,
          travel: r.width - r.height,
          axis: null,
          stroking: false,
        };
      },
      onPointerMove(e: PointerEvent<HTMLElement>) {
        const pr = press.current;
        if (!pr || pr.id !== e.pointerId) return;
        const dx = e.clientX - pr.x0;
        pr.axis ??= gestureAxis(dx, e.clientY - pr.y0, SCRUB_THRESHOLD_PX);
        if (pr.axis === 'y') {
          // a stroke: the first row takes the other state, the rows swept take the same
          beginStroke(pr, !pr.start);
        } else if (pr.axis === 'x' && swipe && !pr.stroking) {
          const s = swipeState(dx, SCRUB_THRESHOLD_PX);
          const now = s ?? pr.start;
          if (now !== p.value) p.onChange(now);
          setKnob(knobPos(pr.start, dx, pr.travel));
          // the swipe left its row: it goes on as a stroke with the state it set
          if (e.clientY < pr.top || e.clientY > pr.bottom) beginStroke(pr, now);
        }
        if (pr.stroking) p.stroke?.move(e.clientY);
      },
      onPointerUp(e: PointerEvent<HTMLElement>) {
        const pr = finish(e);
        if (!pr || pr.stroking) return;
        if (pr.axis === 'x' && swipe) return; // the swipe already set the value
        p.onChange(!pr.start);
      },
      onPointerCancel: finish,
      onLostPointerCapture: finish,
      onClick(e: MouseEvent<HTMLElement>) {
        // pointer presses are handled above; a click from Space / Enter has detail 0
        if (e.detail === 0 && !p.disabled) p.onChange(!p.value);
      },
      onKeyDown(e: KeyboardEvent<HTMLElement>) {
        if (p.disabled || e.metaKey || e.ctrlKey || e.altKey) return;
        const k = checkboxKey(e);
        if (k === null) return;
        e.preventDefault();
        if (k !== p.value) p.onChange(k);
      },
    },
  };
}

function ToggleBox({
  p,
  look,
  children,
}: {
  p: ToggleNextProps;
  look: ToggleLook;
  children?: (knob: number | null) => ReactNode;
}) {
  const g = useToggleGesture(p, look !== 'button');
  const role = look === 'switch' ? 'switch' : look === 'checkbox' ? 'checkbox' : undefined;
  const style =
    g.knob === null ? undefined : ({ '--ltg-k': g.knob } as CSSProperties & Record<string, number>);
  return (
    <span className="ltg-row" data-look={look}>
      <button
        type="button"
        className={`ltg ltg-${look} lfs`}
        {...fieldStateAttrs(p)}
        role={role}
        aria-checked={role ? p.value : undefined}
        aria-pressed={role ? undefined : p.value}
        aria-label={p.label}
        title={
          p.disabled
            ? `${p.label} (read-only)`
            : look === 'button'
              ? `${p.label}: click (${KEY_TIP})`
              : `${p.label}: click, or drag right = on / left = off (${KEY_TIP})`
        }
        disabled={p.disabled}
        data-on={p.value || undefined}
        data-dragging={g.knob !== null || undefined}
        style={style}
        {...g.handlers}
      >
        {children?.(g.knob)}
      </button>
      {p.invalid && !p.disabled && <InvalidGlyph />}
    </span>
  );
}

/** A: a switch, track + round knob. */
export function SwitchNext(p: ToggleNextProps) {
  return (
    <ToggleBox p={p} look="switch">
      {() => <span className="ltg-knob" aria-hidden="true" />}
    </ToggleBox>
  );
}

/** B: a checkbox, a filled square with a check when on. */
export function CheckboxNext(p: ToggleNextProps) {
  return (
    <ToggleBox p={p} look="checkbox">
      {() => (
        <svg className="ltg-check" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M2.5 6.2 5 8.6 9.6 3.6" />
        </svg>
      )}
    </ToggleBox>
  );
}

/** C: a flat filled button (Ableton-like); `icon` inside, a power glyph by default. */
export function FlatToggleNext(p: ToggleNextProps & { icon?: ReactNode }) {
  return (
    <ToggleBox p={p} look="button">
      {() =>
        p.icon ?? (
          <svg className="ltg-icon" viewBox="0 0 12 12" aria-hidden="true">
            <path d="M6 1.5v4M3.4 3.2a3.6 3.6 0 1 0 5.2 0" />
          </svg>
        )
      }
    </ToggleBox>
  );
}

export const TOGGLE_LOOKS = {
  switch: SwitchNext,
  checkbox: CheckboxNext,
  button: FlatToggleNext,
} as const;

const STROKE_ROWS = 5;
const START_ROWS: readonly boolean[] = [true, false, false, true, false];

/** One column of 5 toggles of one look: a vertical stroke sets the rows it sweeps. */
function StrokeColumn({ look, state }: { look: ToggleLook; state: FieldStateProps }) {
  const [values, setValues] = useState<boolean[]>([...START_ROWS]);
  const [swept, setSwept] = useState<{ from: number; to: number } | null>(null);
  const cells = useRef<(HTMLDivElement | null)[]>([]);
  const live = useRef<{ before: boolean[]; start: number; state: boolean } | null>(null);
  const Toggle = TOGGLE_LOOKS[look];

  const strokeOf = (i: number): StrokeRow => ({
    begin(s) {
      live.current = { before: values, start: i, state: s };
      setValues(applyStroke(values, i, i, s));
      setSwept(strokeRange(i, i));
    },
    move(y) {
      const l = live.current;
      if (!l) return;
      const rects = cells.current.map((c) => {
        const r = c?.getBoundingClientRect();
        return { top: r?.top ?? 0, bottom: r?.bottom ?? 0 };
      });
      const at = rowAtY(y, rects);
      setValues(applyStroke(l.before, l.start, at, l.state));
      setSwept(strokeRange(l.start, at));
    },
    end() {
      live.current = null;
      setSwept(null);
    },
  });

  return (
    <div className="ltg-col" data-look={look}>
      {values.map((v, i) => (
        <div
          key={i}
          ref={(el) => {
            cells.current[i] = el;
          }}
          className="ltg-cell"
          data-swept={(swept && inStroke(i, swept)) || undefined}
        >
          <Toggle
            label={`Track ${i + 1} ${look}`}
            value={v}
            onChange={(nv) => setValues((vs) => vs.map((x, j) => (j === i ? nv : x)))}
            stroke={strokeOf(i)}
            inRow
            {...state}
          />
        </div>
      ))}
    </div>
  );
}

/** The stroke panel: a column of 5 rows per look (A switch, B checkbox, C button). */
export function ToggleStrokeNext(state: FieldStateProps) {
  return (
    <div className="ltg-stroke" data-testid="toggle-stroke">
      <div className="ltg-col ltg-col-labels" aria-hidden="true">
        {Array.from({ length: STROKE_ROWS }, (_, i) => (
          <div key={i} className="ltg-cell">
            {i + 1}
          </div>
        ))}
      </div>
      <StrokeColumn look="switch" state={state} />
      <StrokeColumn look="checkbox" state={state} />
      <StrokeColumn look="button" state={state} />
    </div>
  );
}
