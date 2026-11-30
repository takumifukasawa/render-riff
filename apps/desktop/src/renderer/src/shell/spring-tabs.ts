/**
 * PB05 (decision 0016 Q127): spring-loaded dock tabs, like UE5. While a Project panel drag (its
 * custom MIME type only; dockview's own panel-rearranging drags and other drags are left alone)
 * hovers a dock tab header for `SPRING_TAB_DELAY_MS`, that tab becomes active in its group, so the
 * drag can go on into it (e.g. Project -> Hierarchy, one group in the Production layout). Leaving
 * the header first cancels; the drag itself is never interrupted; a release on the header does
 * nothing (nothing here handles a drop). The activated tab stays active after the drag (UE5).
 *
 * The timer is pure (`createSpringTabs` .. `springDue`, times passed in); `attachSpringTabs` is
 * the DOM side (capture-phase drag listeners on the dock's root, one timeout).
 */

/** How long a drag must hover a tab header before the tab activates (ms). */
export const SPRING_TAB_DELAY_MS = 500;

/** The hover in progress: `target` = the hovered tab's panel id (null: none). */
export type SpringTabs = {
  delayMs: number;
  target: string | null;
  since: number;
  /** The current hover already activated its tab (fires once per hover). */
  fired: boolean;
};

export function createSpringTabs(delayMs: number = SPRING_TAB_DELAY_MS): SpringTabs {
  return { delayMs, target: null, since: 0, fired: false };
}

/**
 * The drag is over tab `id` at `now` (dragenter / every dragover). Same tab: the hover goes on;
 * another tab: a new wait. Returns the ms still to wait (null: this hover already fired).
 */
export function springEnter(s: SpringTabs, id: string, now: number): number | null {
  if (s.target !== id) {
    s.target = id;
    s.since = now;
    s.fired = false;
  }
  if (s.fired) return null;
  return Math.max(0, s.since + s.delayMs - now);
}

/** The drag left the tab headers (or ended): the wait is cancelled. */
export function springLeave(s: SpringTabs): void {
  s.target = null;
  s.fired = false;
}

/** The tab to activate at `now`, once per hover (null: none yet / none hovered / already fired). */
export function springDue(s: SpringTabs, now: number): string | null {
  if (s.target === null || s.fired || now - s.since < s.delayMs) return null;
  s.fired = true;
  return s.target;
}

/** The dockview tab header element (`.dv-tab`, `data-tab-panel-id`) under `t`, if any. */
function tabPanelIdOf(root: HTMLElement, t: EventTarget | null): string | null {
  if (!(t instanceof Element)) return null;
  const tab = t.closest<HTMLElement>('.dv-tab[data-tab-panel-id]');
  if (!tab || !root.contains(tab)) return null;
  return tab.dataset['tabPanelId'] ?? null;
}

export type SpringTabsOptions = {
  /** Whether the drag may spring tabs open (PB05: only the Project panel's MIME type). */
  accepts: (dt: DataTransfer | null) => boolean;
  /** Activate the tab of panel `id` in its group. */
  activate: (id: string) => void;
  delayMs?: number;
  now?: () => number;
};

/** Installs the spring-loaded tabs on the dock's `root`; returns the remover. */
export function attachSpringTabs(root: HTMLElement, opts: SpringTabsOptions): () => void {
  const s = createSpringTabs(opts.delayMs);
  const now = opts.now ?? (() => performance.now());
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** The element the drag last entered: a dragleave from it with no new enter = left the window. */
  let lastEnter: EventTarget | null = null;
  const clear = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const leave = () => {
    clear();
    springLeave(s);
  };
  const fire = () => {
    timer = null;
    const id = springDue(s, now());
    if (id !== null) opts.activate(id);
  };
  const over = (e: DragEvent) => {
    if (!opts.accepts(e.dataTransfer)) return;
    if (e.type === 'dragenter') lastEnter = e.target;
    const id = tabPanelIdOf(root, e.target);
    if (id === null) {
      leave();
      return;
    }
    const before = s.target;
    const wait = springEnter(s, id, now());
    if (wait === null) return;
    if (timer === null || before !== id) {
      clear();
      timer = setTimeout(fire, wait);
    }
  };
  const left = (e: DragEvent) => {
    if (e.target === lastEnter) {
      lastEnter = null;
      leave();
    }
  };
  const ended = () => {
    lastEnter = null;
    leave();
  };
  root.addEventListener('dragenter', over, true);
  root.addEventListener('dragover', over, true);
  root.addEventListener('dragleave', left, true);
  root.addEventListener('drop', ended, true);
  window.addEventListener('dragend', ended, true);
  return () => {
    leave();
    root.removeEventListener('dragenter', over, true);
    root.removeEventListener('dragover', over, true);
    root.removeEventListener('dragleave', left, true);
    root.removeEventListener('drop', ended, true);
    window.removeEventListener('dragend', ended, true);
  };
}
