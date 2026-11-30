import { TRAFFIC_LIGHT_POSITION, type TitleBarKind } from '../shared/title-bar';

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

export interface OutputFrameOptions {
  /** BrowserWindow constructor options for the output window's frame. */
  options: {
    frame?: false;
    titleBarStyle?: 'hidden';
    trafficLightPosition?: { x: number; y: number };
    enableLargerThanScreen: true;
  };
  /** Hidden title bar: the traffic lights exist and are shown only while windowed (T423). */
  trafficLights: boolean;
}

/**
 * The output window's frame, the one per-platform decision (decision 0011 #5 / #6, T423). The
 * frame cannot be toggled after creation and recreating the window would reset the GPU device, so
 * the same window serves windowed (draggable) and fullscreen (borderless) use:
 * - macOS foreground: `titleBarStyle: 'hidden'` (content under the title bar, traffic lights
 *   toggled with `setWindowButtonVisibility`); the page draws a drag strip while windowed.
 * - everything else: frameless (`frame: false`); the page's drag strip (`-webkit-app-region`) moves
 *   it, there are no native buttons (Windows / Linux are not checked in stage 4).
 * - background mode (agent runs): frameless off-screen (see `WindowOptions.offscreen`); a framed
 *   window would be clamped back onto a display by macOS.
 * `enableLargerThanScreen` always: setBounds(display.bounds) must not be clamped.
 */
export function outputFrameOptions(env: Env, platform: string): OutputFrameOptions {
  const hidden = platform === 'darwin' && !isBackgroundMode(env);
  return hidden
    ? {
        options: {
          titleBarStyle: 'hidden',
          trafficLightPosition: { x: 10, y: 8 },
          enableLargerThanScreen: true,
        },
        trafficLights: true,
      }
    : { options: { frame: false, enableLargerThanScreen: true }, trafficLights: false };
}

export interface EditorFrameOptions {
  /** BrowserWindow constructor options for the editor's frame (merged under the off-screen ones). */
  options: {
    titleBarStyle?: 'hiddenInset';
    trafficLightPosition?: { x: number; y: number };
    frame?: false;
  };
  /** Which title bar the page draws / makes room for. */
  kind: TitleBarKind;
}

/**
 * The editor window's frame (U11 / UI04, decisions 0013 addendum and 0017): the title bar is ours.
 * - macOS foreground: `titleBarStyle: 'hiddenInset'`, the traffic lights kept (they carry the OS
 *   window behaviours: full screen, tiling) and centred in the header row, which is the drag area
 *   (double-click follows the OS setting).
 * - Windows / Linux foreground: frameless; the page draws the title bar (in-window menu, designed
 *   minimise / maximise / close through the chrome IPC).
 * - background mode (agents / e2e), any platform: no frame option at all; the window is frameless
 *   off-screen through `WindowOptions.offscreen` (a framed window is clamped back onto a display)
 *   and the page draws no title bar (`kind: 'none'`).
 */
export function editorFrameOptions(env: Env, platform: string): EditorFrameOptions {
  if (isBackgroundMode(env)) return { options: {}, kind: 'none' };
  if (platform === 'darwin')
    return {
      options: {
        titleBarStyle: 'hiddenInset',
        trafficLightPosition: { ...TRAFFIC_LIGHT_POSITION },
      },
      kind: 'mac',
    };
  if (platform === 'win32') return { options: { frame: false }, kind: 'win' };
  return { options: { frame: false }, kind: 'linux' };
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
