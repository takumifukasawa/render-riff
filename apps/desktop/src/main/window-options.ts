export type Env = Record<string, string | undefined>;

export function isBackgroundMode(env: Env): boolean {
  const flag = env['RENDER_RIFF_BACKGROUND'];
  if (flag === '1') return true;
  if (flag === '0') return false; // explicit human opt-out inside a Claude Code terminal
  // Claude Code sets CLAUDECODE in every agent shell; never steal focus from agents.
  return !!env['CLAUDECODE'];
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowOptions {
  show: boolean;
  backgroundThrottling: boolean;
  /** Call win.showInactive() on ready-to-show instead of letting the window activate. */
  showInactiveOnReady: boolean;
  /**
   * Background mode: BrowserWindow options that keep the window from ever being seen above the
   * user's windows. showInactive() does not activate the app but still orders the window to the
   * front of the window list (macOS), so the window is shown entirely outside every display.
   * macOS clamps a framed window back onto a display when it is ordered in (x 1712 -> 232 on a
   * 1512-wide display; a later setPosition still leaves 40 px on screen); Electron skips that
   * clamp only for `frame: false` + `enableLargerThanScreen: true`. Nobody sees the window, so
   * the missing title bar costs nothing. Undefined in foreground mode (the OS places it).
   */
  offscreen?: { x: number; y: number; frame: false; enableLargerThanScreen: true };
}

/** Gap between the right edge of the right-most display and the off-screen window. */
export const OFFSCREEN_GAP = 200;

/**
 * Top-left corner that keeps a window entirely outside every display: to the right of the
 * right-most display edge, at the top of the primary row. Works for any arrangement because no
 * display extends further right than `maxRight`.
 */
export function offscreenPosition(displays: readonly Rect[]): { x: number; y: number } {
  const maxRight = displays.reduce((m, d) => Math.max(m, d.x + d.width), 0);
  const minTop = displays.reduce((m, d) => Math.min(m, d.y), 0);
  return { x: maxRight + OFFSCREEN_GAP, y: minTop };
}

/** True when `win` overlaps no display (what the off-screen placement must achieve). */
export function isOffscreen(win: Rect, displays: readonly Rect[]): boolean {
  return displays.every(
    (d) =>
      win.x >= d.x + d.width ||
      win.x + win.width <= d.x ||
      win.y >= d.y + d.height ||
      win.y + win.height <= d.y,
  );
}

/**
 * Background mode: never activate/focus the app, never order the window above other apps'
 * windows (off-screen), keep rAF unthrottled for E2E/metrics.
 */
export function windowOptionsFor(env: Env, displays: readonly Rect[] = []): WindowOptions {
  const bg = isBackgroundMode(env);
  const o: WindowOptions = { show: !bg, backgroundThrottling: !bg, showInactiveOnReady: bg };
  if (bg)
    o.offscreen = { ...offscreenPosition(displays), frame: false, enableLargerThanScreen: true };
  return o;
}

/**
 * Chromium switches for background mode: an off-screen (occluded) window would otherwise be
 * treated as hidden and stop rendering / have its timers throttled.
 */
export function backgroundSwitches(env: Env): string[] {
  if (!isBackgroundMode(env)) return [];
  return [
    'disable-backgrounding-occluded-windows',
    'disable-renderer-backgrounding',
    'disable-background-timer-throttling',
  ];
}
