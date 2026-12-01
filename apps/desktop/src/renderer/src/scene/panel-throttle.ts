/**
 * RF04: how often the editor's panels (Inspector, Hierarchy, Project: `useEditorScene`) follow the
 * scene document WHILE A DRAG EDITS IT (a coalescing transaction is open: gizmo move / rotate, a
 * number scrub). A drag sends one edit per pointer sample (up to ~250 / s with raw pointer
 * updates); re-rendering the panels on each one cost the editor ~9 ms of main thread per edit
 * (the Inspector's multi-column layout alone ~6 ms, measured at 1800 x 1100 CSS px, DPR 2), so
 * with a real mouse the editor fell to ~40 frames / s and the Scene view picture it shows came
 * 40-100 ms late. During a drag the panels now follow at most every PANEL_DRAG_MS (the last
 * change always lands: a trailing notification); outside a drag (and on the commit that ends one)
 * every change is passed on at once. The Scene view overlay does not go through this (it redraws
 * on every edit).
 *
 * Plain data + functions (panel-throttle.test.ts).
 */

/** Panels follow a drag at most this often (ms): 20 / s. */
export const PANEL_DRAG_MS = 50;

export type PanelThrottle = {
  readonly ms: number;
  readonly now: () => number;
  readonly setTimer: (cb: () => void, ms: number) => unknown;
  readonly clearTimer: (t: unknown) => void;
  readonly notify: () => void;
  /** When the panels were last notified (-Infinity: never). */
  last: number;
  timer: unknown;
};

export type PanelThrottleOptions = {
  notify: () => void;
  ms?: number;
  now?: () => number;
  setTimer?: (cb: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
};

export function createPanelThrottle(o: PanelThrottleOptions): PanelThrottle {
  return {
    ms: o.ms ?? PANEL_DRAG_MS,
    now: o.now ?? (() => performance.now()),
    setTimer: o.setTimer ?? ((cb, ms) => setTimeout(cb, ms)),
    clearTimer: o.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>)),
    notify: o.notify,
    last: -Infinity,
    timer: null,
  };
}

function fire(t: PanelThrottle): void {
  if (t.timer !== null) t.clearTimer(t.timer);
  t.timer = null;
  t.last = t.now();
  t.notify();
}

/**
 * The document changed; `dragging` = a coalescing transaction is open. Not dragging: notified now.
 * Dragging: now if the last notification is at least `ms` old, else once when it is (one timer).
 */
export function changePanelThrottle(t: PanelThrottle, dragging: boolean): void {
  if (!dragging) {
    fire(t);
    return;
  }
  const wait = t.last + t.ms - t.now();
  if (wait <= 0) {
    fire(t);
    return;
  }
  if (t.timer === null)
    t.timer = t.setTimer(() => {
      t.timer = null;
      fire(t);
    }, wait);
}

/** Unsubscribed: a pending notification is dropped. */
export function disposePanelThrottle(t: PanelThrottle): void {
  if (t.timer !== null) t.clearTimer(t.timer);
  t.timer = null;
}
