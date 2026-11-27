/**
 * Main-process side of the monitor windows (T421): the renderer opens them with `window.open`
 * (shared/monitors.ts frame names). Only those are allowed (about:blank, a monitor frame name);
 * everything else stays denied. The created BrowserWindow follows the same rules as the main
 * window (architecture.md "Window ordering"):
 *
 * - always created hidden and shown with `showInactive()` (never activates the app, never takes
 *   focus; a human clicks it to give it keys);
 * - background mode: off-screen (frameless + `enableLargerThanScreen`, right of every display),
 *   never focusable, never ordered above the user's windows;
 * - `backgroundThrottling: false` (the output renderer's frame loop draws into it; S401).
 *
 * The decision is a pure function (monitor-windows.test.ts); `installMonitorWindows` wires it.
 */
import type { BrowserWindow, BrowserWindowConstructorOptions } from 'electron';
import { MONITOR_SIZE, monitorFromFrameName, type MonitorName } from '../shared/monitors';
import { isOffscreen, windowOptionsFor, type Env, type Rect } from './window-options';

export type MonitorOpenDecision =
  | { action: 'deny' }
  | { action: 'allow'; overrideBrowserWindowOptions: BrowserWindowConstructorOptions };

/** Options of a monitor window (null = not a monitor request). */
export function monitorWindowOptions(
  details: { url: string; frameName: string },
  env: Env,
  displays: readonly Rect[],
): { monitor: MonitorName; options: BrowserWindowConstructorOptions } | null {
  const monitor = monitorFromFrameName(details.frameName);
  if (!monitor || (details.url !== '' && details.url !== 'about:blank')) return null;
  const o = windowOptionsFor(env, displays);
  const background = !!o.offscreen;
  return {
    monitor,
    options: {
      width: MONITOR_SIZE.width,
      height: MONITOR_SIZE.height,
      useContentSize: true,
      ...o.offscreen,
      show: false,
      ...(background ? { focusable: false } : {}),
      backgroundColor: '#000000',
      autoHideMenuBar: true,
      webPreferences: {
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false,
      },
    },
  };
}

export function decideMonitorOpen(
  details: { url: string; frameName: string },
  env: Env,
  displays: readonly Rect[],
): MonitorOpenDecision {
  const m = monitorWindowOptions(details, env, displays);
  return m ? { action: 'allow', overrideBrowserWindowOptions: m.options } : { action: 'deny' };
}

/**
 * Allow the monitor windows of `win`'s page. `displays` is read per request (the arrangement
 * may change). Returns nothing; children die with the opener page.
 */
export function installMonitorWindows(
  win: BrowserWindow,
  env: Env,
  displays: () => Rect[],
  log: (line: string) => void = (l) => console.log(l),
): void {
  win.webContents.setWindowOpenHandler((d) => decideMonitorOpen(d, env, displays()));
  win.webContents.on('did-create-window', (child, details) => {
    const monitor = monitorFromFrameName(details.frameName);
    child.webContents.on('will-navigate', (e) => e.preventDefault());
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    // Created hidden (show: false): order it in without activating the app or focusing it.
    child.showInactive();
    const b = child.getBounds();
    log(
      `[window] monitor ${monitor ?? '?'} bounds ${JSON.stringify(b)} offscreen=${isOffscreen(b, displays())}`,
    );
  });
}
