/**
 * The Hierarchy tree's remembered expanded / collapsed rows (SC06, decision 0014 addendum: an
 * editor setting, not part of the scene file). Kept in the editor page's localStorage like the
 * inspector's open sections (`rr.inspector`, inspector-state.ts), versioned. Rows are expanded by
 * default; only the collapsed entity ids are stored, per scene name:
 *
 *   { "version": 1, "collapsed": { "main": ["e-0123456789"] } }
 *
 * Ids that are no longer in the scene are pruned (`pruneCollapsed`, run by the panel whenever the
 * scene changes), so the setting does not grow with deleted entities. An unknown version or a
 * corrupt value starts from the default (all expanded). Plain data + functions.
 */
import { useSyncExternalStore } from 'react';
import type { Scene } from '@render-riff/scene';
import type { StorageLike } from '../inspector/inspector-state';

export const TREE_STATE_VERSION = 1;
export const TREE_STATE_KEY = 'rr.hierarchy';

export type TreeState = {
  version: typeof TREE_STATE_VERSION;
  /** Collapsed entity ids by scene name (no empty lists). */
  collapsed: Readonly<Record<string, readonly string[]>>;
};

const DEFAULT: TreeState = Object.freeze({ version: TREE_STATE_VERSION, collapsed: {} });
const NONE: readonly string[] = Object.freeze([]);

export function parseTreeState(text: string | null): TreeState {
  if (text === null) return DEFAULT;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return DEFAULT;
  }
  const isObj = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v);
  if (!isObj(raw) || raw['version'] !== TREE_STATE_VERSION) return DEFAULT;
  const c = raw['collapsed'];
  if (!isObj(c)) return DEFAULT;
  const collapsed: Record<string, readonly string[]> = {};
  for (const [scene, ids] of Object.entries(c)) {
    if (!Array.isArray(ids) || !ids.every((x) => typeof x === 'string')) return DEFAULT;
    if (ids.length > 0) collapsed[scene] = [...new Set(ids as string[])];
  }
  return { version: TREE_STATE_VERSION, collapsed };
}

export function serializeTreeState(s: TreeState): string {
  return JSON.stringify({ version: s.version, collapsed: s.collapsed });
}

/** The collapsed ids of scene `scene`. */
export function collapsedIds(s: TreeState, scene: string): readonly string[] {
  return Object.hasOwn(s.collapsed, scene) ? s.collapsed[scene]! : NONE;
}

function withIds(s: TreeState, scene: string, ids: readonly string[]): TreeState {
  const collapsed = { ...s.collapsed };
  if (ids.length > 0) collapsed[scene] = ids;
  else delete collapsed[scene];
  return { version: s.version, collapsed };
}

/** The state with row `id` of `scene` collapsed / expanded (the same object when unchanged). */
export function setRowCollapsed(
  s: TreeState,
  scene: string,
  id: string,
  collapsed: boolean,
): TreeState {
  const ids = collapsedIds(s, scene);
  if (ids.includes(id) === collapsed) return s;
  return withIds(s, scene, collapsed ? [...ids, id] : ids.filter((x) => x !== id));
}

/** SC1: the state with every ancestor of entity `id` expanded, so that its row is visible. */
export function expandAncestors(s: TreeState, name: string, scene: Scene, id: string): TreeState {
  const parentOf = new Map(scene.entities.map((e) => [e.id, e.parent] as const));
  const above = new Set<string>();
  for (let p = parentOf.get(id) ?? null; p !== null && !above.has(p); p = parentOf.get(p) ?? null)
    above.add(p);
  const ids = collapsedIds(s, name);
  const kept = ids.filter((x) => !above.has(x));
  return kept.length === ids.length ? s : withIds(s, name, kept);
}

/** The state without `scene`'s ids that are not in `live` (the same object when unchanged). */
export function pruneCollapsed(s: TreeState, scene: string, live: ReadonlySet<string>): TreeState {
  const ids = collapsedIds(s, scene);
  const kept = ids.filter((id) => live.has(id));
  return kept.length === ids.length ? s : withIds(s, scene, kept);
}

export type TreeStore = {
  state: TreeState;
  listeners: Set<() => void>;
  storage: StorageLike | null;
};

export function createTreeStore(storage: StorageLike | null): TreeStore {
  let text: string | null = null;
  try {
    text = storage?.getItem(TREE_STATE_KEY) ?? null;
  } catch {
    /* storage unavailable */
  }
  return { state: parseTreeState(text), listeners: new Set(), storage };
}

function commit(store: TreeStore, next: TreeState): void {
  if (next === store.state) return;
  store.state = next;
  try {
    store.storage?.setItem(TREE_STATE_KEY, serializeTreeState(next));
  } catch {
    /* storage unavailable: kept in memory */
  }
  for (const cb of [...store.listeners]) cb();
}

export function setTreeRowCollapsed(
  store: TreeStore,
  scene: string,
  id: string,
  collapsed: boolean,
): void {
  commit(store, setRowCollapsed(store.state, scene, id, collapsed));
}

export function revealTreeRow(store: TreeStore, name: string, scene: Scene, id: string): void {
  commit(store, expandAncestors(store.state, name, scene, id));
}

export function pruneTreeStore(store: TreeStore, scene: string, live: ReadonlySet<string>): void {
  commit(store, pruneCollapsed(store.state, scene, live));
}

export function subscribeTreeStore(store: TreeStore, cb: () => void): () => void {
  store.listeners.add(cb);
  return () => {
    store.listeners.delete(cb);
  };
}

let appStore: TreeStore | null = null;

/** The editor page's store (localStorage). */
export function getTreeStore(): TreeStore {
  if (!appStore) {
    let storage: StorageLike | null;
    try {
      storage = typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
      storage = null; // access denied
    }
    appStore = createTreeStore(storage);
  }
  return appStore;
}

export function useTreeState(store: TreeStore = getTreeStore()): TreeState {
  return useSyncExternalStore(
    (cb) => subscribeTreeStore(store, cb),
    () => store.state,
  );
}
