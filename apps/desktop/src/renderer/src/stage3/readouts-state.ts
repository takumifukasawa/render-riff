/**
 * EDITOR window, U10: whether the stage-3 readouts over the image in the Show layout are expanded
 * (default collapsed to one line). An editor setting (not in the scene file) in the page's
 * localStorage like `rr.sceneView`:  { "version": 1, "expanded": false }. An unknown version or a
 * bad value falls back to the default. Plain data + functions.
 */
import { useSyncExternalStore } from 'react';
import type { StorageLike } from '../inspector/inspector-state';

export const READOUTS_KEY = 'rr.stage3Readouts';
export const READOUTS_VERSION = 1;

export type ReadoutsSettings = { version: 1; expanded: boolean };

export const DEFAULT_READOUTS: ReadoutsSettings = Object.freeze({
  version: READOUTS_VERSION,
  expanded: false,
});

export function parseReadouts(text: string | null): ReadoutsSettings {
  if (text === null) return DEFAULT_READOUTS;
  try {
    const r = JSON.parse(text) as Partial<ReadoutsSettings> | null;
    if (!r || typeof r !== 'object' || r.version !== READOUTS_VERSION) return DEFAULT_READOUTS;
    return {
      version: READOUTS_VERSION,
      expanded: typeof r.expanded === 'boolean' ? r.expanded : DEFAULT_READOUTS.expanded,
    };
  } catch {
    return DEFAULT_READOUTS;
  }
}

export type ReadoutsStore = {
  state: ReadoutsSettings;
  listeners: Set<() => void>;
  storage: StorageLike | null;
};

export function createReadoutsStore(storage: StorageLike | null): ReadoutsStore {
  let text: string | null = null;
  try {
    text = storage?.getItem(READOUTS_KEY) ?? null;
  } catch {
    /* storage unavailable */
  }
  return { state: parseReadouts(text), listeners: new Set(), storage };
}

export function setReadoutsExpanded(store: ReadoutsStore, expanded: boolean): void {
  if (store.state.expanded === expanded) return;
  store.state = { version: READOUTS_VERSION, expanded };
  try {
    store.storage?.setItem(READOUTS_KEY, JSON.stringify(store.state));
  } catch {
    /* kept in memory */
  }
  for (const cb of [...store.listeners]) cb();
}

let appStore: ReadoutsStore | null = null;

/** The editor page's store (localStorage). */
export function getReadoutsStore(): ReadoutsStore {
  if (!appStore) {
    let storage: StorageLike | null;
    try {
      storage = typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
      storage = null; // access denied
    }
    appStore = createReadoutsStore(storage);
  }
  return appStore;
}

export function useReadoutsExpanded(store: ReadoutsStore = getReadoutsStore()): boolean {
  return useSyncExternalStore(
    (cb) => {
      store.listeners.add(cb);
      return () => void store.listeners.delete(cb);
    },
    () => store.state.expanded,
  );
}

/** Set the app store's value (the readouts' toggle). */
export function readoutsExpandedSetter(expanded: boolean): void {
  setReadoutsExpanded(getReadoutsStore(), expanded);
}
