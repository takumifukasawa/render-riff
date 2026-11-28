/**
 * Latching panics from the UI (V02, decision 0013 addendum): a key or button press sends the
 * absolute mode it asks for (`panic.set`), computed from what the UI shows, not a toggle the
 * engine resolves. The engine state reaches the UI with the HUD tick (250 ms + IPC late), so a
 * press is shown at once and its request wins over the HUD for `PANIC_REQUEST_HOLD_MS`: a second
 * click "because it did not light up yet" turns it off as the user sees it, never on-on-off.
 * Pure functions + one module-level request per window (each window is its own page).
 */
import type { PanicMode } from '../host/panic';

export type PanicRequest = { mode: PanicMode; at: number };

/** Longer than a HUD tick + IPC round trip; shorter than a human double check. */
export const PANIC_REQUEST_HOLD_MS = 1000;

/** The mode a press of `m` asks for: `m`, or `off` when `m` is the one shown (release). */
export function panicRequestFor(shown: PanicMode, m: Exclude<PanicMode, 'off'>): PanicMode {
  return shown === m ? 'off' : m;
}

/** What the UI shows: a fresh request, else the engine's state. */
export function shownPanicMode(
  engine: PanicMode,
  req: PanicRequest | null,
  now: number,
): PanicMode {
  return req && now - req.at < PANIC_REQUEST_HOLD_MS ? req.mode : engine;
}
