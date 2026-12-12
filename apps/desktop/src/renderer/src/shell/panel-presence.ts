/**
 * EDITOR window (TB7c, decision 0029 §5): whether each panel is in the shell now, for code that
 * acts on a panel being open rather than mounted (panels are kept alive in their host elements, so
 * their React trees never unmount). One page-wide store, written by DockShell.
 *
 * - `shown`: its tab is the active one of a visible dock group, or it is the narrow drawer.
 * - `hidden`: in the dock behind another tab of its group (or in a group the dock hides).
 * - `closed`: not in the dock (tab closed, a layout without it such as Show) and not the drawer
 *   (a rail panel while the window is narrow is closed until its drawer opens).
 *
 * The editor window's own visibility (minimized, another app in front) does not count.
 * Plain data + functions.
 */

export type PanelPresence = 'shown' | 'hidden' | 'closed';

/** What `dockPanelPresence` reads of a dockview panel (a structural subset of its api). */
export type DockPanelLike = {
  id: string;
  api: { isVisible: boolean };
  group: { api: { isVisible: boolean } };
};

/**
 * The presence of every id in `ids`: the dock's panels (`panels`), and with the rail (narrow
 * Production) the rail panels are only ever `shown` (the drawer) or `closed`.
 */
export function dockPanelPresence(
  ids: readonly string[],
  panels: readonly DockPanelLike[],
  rail: { on: boolean; panels: readonly string[]; drawer: string | null },
): Map<string, PanelPresence> {
  const byId = new Map(panels.map((p) => [p.id, p]));
  const out = new Map<string, PanelPresence>();
  for (const id of ids) {
    if (rail.on && rail.panels.includes(id)) {
      out.set(id, rail.drawer === id ? 'shown' : 'closed');
      continue;
    }
    const p = byId.get(id);
    out.set(id, !p ? 'closed' : p.api.isVisible && p.group.api.isVisible ? 'shown' : 'hidden');
  }
  return out;
}

type Store = { map: Map<string, PanelPresence>; listeners: Set<() => void> };

const store: Store = { map: new Map(), listeners: new Set() };

/** The presence of panel `id` now (`closed` until the shell says otherwise). */
export const panelPresence = (id: string): PanelPresence => store.map.get(id) ?? 'closed';

/** Replace the whole picture; listeners run once when anything changed. */
export function setPanelPresences(next: ReadonlyMap<string, PanelPresence>): void {
  let changed = next.size !== store.map.size;
  if (!changed)
    for (const [id, p] of next)
      if (store.map.get(id) !== p) {
        changed = true;
        break;
      }
  if (!changed) return;
  store.map = new Map(next);
  for (const cb of [...store.listeners]) cb();
}

export function subscribePanelPresence(cb: () => void): () => void {
  store.listeners.add(cb);
  return () => void store.listeners.delete(cb);
}
