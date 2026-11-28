/**
 * The value a slider shows while the user moves it (V03, review "slider freezes after a keyboard
 * change"). The inspector shows the engine's value (4 Hz `hud.tick`), except:
 * - while the pointer drags: the dragged value (the HUD lags behind the hand);
 * - after a keyboard change or a pointer release: the sent value until the HUD reports it, at most
 *   `HOLD_MS` (so the slider neither snaps back to an older HUD value nor stays frozen: a MIDI or
 *   other external change shows although the slider keeps focus).
 */
import type { ParamValue } from '@render-riff/params';

/** Two HUD periods (4 Hz) plus a little latency. */
export const HOLD_MS = 600;

export type HeldValue = {
  value: ParamValue;
  /** `null` = the pointer is down (held until released); else the time the hold ends. */
  until: number | null;
};

export function sameParamValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((x, i) => x === b[i]);
  return a === b;
}

/** The hold after the user changed the value (`pointer`: by dragging with the pointer). */
export function changedHeld(value: ParamValue, pointer: boolean, now: number): HeldValue {
  return { value, until: pointer ? null : now + HOLD_MS };
}

/** Pointer released / focus left: keep the last value for `HOLD_MS` more. */
export function releasedHeld(h: HeldValue | null, now: number): HeldValue | null {
  return h && { value: h.value, until: now + HOLD_MS };
}

/** The HUD reported the held value: stop holding (later external changes show at once). */
export function settledHeld(h: HeldValue | null, external: unknown): HeldValue | null {
  if (!h || h.until === null) return h;
  return sameParamValue(external, h.value) ? null : h;
}

/** The hold is over at `now` (the slider's timer drops it then). */
export function expiredHeld(h: HeldValue | null, now: number): HeldValue | null {
  return h && h.until !== null && now >= h.until ? null : h;
}

/** What the slider shows: the held value, else the engine's. */
export function heldShown<T>(h: HeldValue | null, external: T): T {
  return h ? (h.value as T) : external;
}
