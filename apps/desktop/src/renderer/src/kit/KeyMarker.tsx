/**
 * KeyMarker (decision 0032 D12): the key diamond at the right end of an animatable Inspector row.
 * Presentational only: the state, the blocked reason and the tip text come in as props; the click
 * action is decided at pointerdown from the shown state (`add` unless the marker is `keyed`, then
 * `remove`; never a toggle, so a value committed between pointerdown and click cannot turn an add
 * into a removal) and SENT on click. Between the two a typed value in a focused field commits (its
 * blur; pointerdown blurs it explicitly), so the key holds the committed value (review M1).
 *
 * The slot is a fixed box (`--vj-key-marker-slot`), identical in every state, so a state change
 * never moves a sibling (UI08). It is not a tab stop (keyboard keying stays the panel's K).
 * `blocked` keeps the shape of the state and adds the muted / dashed look; the reason replaces the
 * tip. `aria-disabled` (not `disabled`) keeps the tooltip reachable.
 */
import { useReducer, useRef, type PointerEvent } from 'react';
import { Tooltip } from './Tooltip';

export type KeyMarkerState = 'untracked' | 'animated' | 'partial' | 'keyed';
export type KeyMarkerAction = 'add' | 'remove';

export type KeyMarkerProps = {
  state: KeyMarkerState;
  /** Why a click does nothing (also the tooltip); absent / null: the marker is live. */
  blocked?: string | null;
  /**
   * Tooltip while live: what a click does, the frame and the timeline. A function is called when
   * the pointer enters (the text may depend on the frame; the marker does not re-render per frame).
   */
  tip: string | (() => string);
  /** The field the marker belongs to ("Position"); the accessible name is "Key <label>". */
  label: string;
  /** A click on a live marker, with the action decided at the pointerdown before it. */
  onKey?: (action: KeyMarkerAction) => void;
  testId?: string;
};

const STATE_TEXT: Record<KeyMarkerState, string> = {
  untracked: 'not animated',
  animated: 'animated, no key here',
  partial: 'keyed on some channels',
  keyed: 'keyed',
};

/** The action a click on `state` sends. */
export function keyMarkerAction(state: KeyMarkerState): KeyMarkerAction {
  return state === 'keyed' ? 'remove' : 'add';
}

export function KeyMarker({ state, blocked, tip, label, onKey, testId }: KeyMarkerProps) {
  const reason = blocked || undefined;
  const armed = useRef<KeyMarkerAction | null>(null);
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const press = (e: PointerEvent<HTMLElement>) => {
    armed.current = null;
    if (reason || e.button !== 0) return;
    armed.current = keyMarkerAction(state); // decided now, sent on click
    // commit a typed value of the focused field first (its blur), so the key uses it
    const a = e.currentTarget.ownerDocument.activeElement;
    if (a instanceof HTMLElement && a !== e.currentTarget && a.matches('input, textarea, select'))
      a.blur();
  };
  const click = () => {
    const action = armed.current; // a click with no pointerdown (keyboard, script) does nothing
    armed.current = null;
    if (reason || !action) return;
    onKey?.(action);
  };
  const name = `Key ${label}: ${STATE_TEXT[state]}`;
  const el = (
    <button
      type="button"
      className="rr-key-marker"
      data-state={state}
      data-blocked={reason}
      data-slot="key-marker"
      data-testid={testId}
      tabIndex={-1}
      aria-label={name}
      aria-pressed={state === 'keyed' ? true : state === 'partial' ? 'mixed' : false}
      aria-disabled={reason ? true : undefined}
      onPointerDown={press}
      onPointerCancel={() => (armed.current = null)}
      onClick={click}
      onMouseEnter={typeof tip === 'function' ? refresh : undefined}
    >
      <svg viewBox="0 0 12 12" width="100%" height="100%" aria-hidden="true" focusable="false">
        <path className="rr-key-marker-shape" d="M6 1.5 10.5 6 6 10.5 1.5 6Z" />
        {state === 'partial' && <path className="rr-key-marker-fill" d="M6 1.5 1.5 6 6 10.5Z" />}
      </svg>
    </button>
  );
  return <Tooltip text={reason ?? (typeof tip === 'function' ? tip() : tip)}>{el}</Tooltip>;
}
