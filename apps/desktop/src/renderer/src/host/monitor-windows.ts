/**
 * Monitor windows (T421, decision 0011 #4): the output renderer opens a child window with
 * `window.open('', <monitor frame name>)` (same renderer process, same GPUDevice; S401 measured
 * the second canvas as nearly free) and puts one full-window canvas in its document. The host
 * presents a view into it (render-host `monitor` / the scene view's own output). The opener's
 * rAF keeps driving the frame (S401: under back-pressure only the window whose rAF submits slows).
 *
 * The main process allows only the monitor frame names and creates the BrowserWindow under the
 * window rules (main/monitor-windows.ts: hidden, shown inactive, off-screen in background mode).
 * Closing: `close()`, or the window's own close button (`pagehide` / a `closed` poll) ->
 * `onClosed` once. The opener closes its monitors when it unloads (their canvases die with it).
 *
 * Plain data + functions (no class).
 */
import {
  MONITOR_SIZE,
  monitorFrameName,
  monitorTitle,
  type MonitorName,
} from '../../../shared/monitors';

export interface MonitorWindow {
  readonly name: MonitorName;
  readonly window: Window;
  readonly canvas: HTMLCanvasElement;
  /** Close the window (does not call `onClosed`). */
  close(): void;
}

export interface OpenMonitorOptions {
  /** Defaults to this page's `window.open`. */
  open?: (url: string, target: string, features: string) => Window | null;
  /** The window went away by itself (its close button, the main process). Called once. */
  onClosed: () => void;
  setInterval?: (cb: () => void, ms: number) => unknown;
  clearInterval?: (h: unknown) => void;
  /** Poll period for `window.closed` (pagehide is the fast path). */
  pollMs?: number;
}

export function monitorFeatures(): string {
  return `popup,width=${MONITOR_SIZE.width},height=${MONITOR_SIZE.height}`;
}

/** Opens (or reuses, same name) the monitor window; null when the opener refused it. */
export function openMonitorWindow(name: MonitorName, o: OpenMonitorOptions): MonitorWindow | null {
  const open = o.open ?? ((u, t, f) => window.open(u, t, f));
  const w = open('', monitorFrameName(name), monitorFeatures());
  if (!w) return null;
  const doc = w.document;
  doc.title = monitorTitle(name);
  const body = doc.body ?? doc.documentElement.appendChild(doc.createElement('body'));
  // token-exempt: the monitor window loads no stylesheet (a bare black page)
  body.style.cssText = 'margin:0;background:#000;overflow:hidden;';
  body.replaceChildren();
  const canvas = doc.createElement('canvas');
  canvas.dataset['monitor'] = name;
  canvas.style.cssText = 'display:block;width:100vw;height:100vh;touch-action:none;';
  body.appendChild(canvas);

  const every = o.setInterval ?? ((cb, ms) => setInterval(cb, ms));
  const stop = o.clearInterval ?? ((h) => clearInterval(h as ReturnType<typeof setInterval>));
  let done = false;
  const finish = (notify: boolean) => {
    if (done) return;
    done = true;
    stop(poll);
    w.removeEventListener('pagehide', onHide);
    if (notify) o.onClosed();
  };
  const onHide = () => finish(true);
  w.addEventListener('pagehide', onHide);
  const poll = every(() => {
    if (w.closed) finish(true);
  }, o.pollMs ?? 250);

  return {
    name,
    window: w,
    canvas,
    close: () => {
      finish(false);
      if (!w.closed) w.close();
    },
  };
}
