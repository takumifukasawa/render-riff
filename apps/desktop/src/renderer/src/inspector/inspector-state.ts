/**
 * The inspector's remembered open / closed sections (U03): a small store beside the ui layout
 * state (shell/useUiLayout.ts), versioned, kept in the editor page's localStorage (per user data
 * dir = app-wide, like the editor look preset). Sections are open by default; only the closed ids
 * are stored:
 *
 *   { "version": 1, "closed": ["midi"] }
 *
 * An unknown version or a corrupt value starts from the default (all open). Plain data + functions.
 */
import { useSyncExternalStore } from 'react';

export const INSPECTOR_STATE_VERSION = 1;
export const INSPECTOR_STATE_KEY = 'rr.inspector';

export type InspectorState = {
  version: typeof INSPECTOR_STATE_VERSION;
  /** Ids of the closed sections. */
  closed: readonly string[];
};

export type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

const DEFAULT: InspectorState = Object.freeze({ version: INSPECTOR_STATE_VERSION, closed: [] });

export function parseInspectorState(text: string | null): InspectorState {
  if (text === null) return DEFAULT;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return DEFAULT;
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return DEFAULT;
  const r = raw as Record<string, unknown>;
  if (r['version'] !== INSPECTOR_STATE_VERSION) return DEFAULT;
  const closed = r['closed'];
  if (!Array.isArray(closed) || !closed.every((x) => typeof x === 'string')) return DEFAULT;
  return { version: INSPECTOR_STATE_VERSION, closed: [...new Set(closed as string[])] };
}

export function serializeInspectorState(s: InspectorState): string {
  return JSON.stringify({ version: s.version, closed: s.closed });
}

export function isSectionOpen(s: InspectorState, id: string): boolean {
  return !s.closed.includes(id);
}

/** The state with section `id` open / closed (the same object when nothing changes). */
export function setSectionOpen(s: InspectorState, id: string, open: boolean): InspectorState {
  if (isSectionOpen(s, id) === open) return s;
  return {
    version: s.version,
    closed: open ? s.closed.filter((x) => x !== id) : [...s.closed, id],
  };
}

export type InspectorStore = {
  state: InspectorState;
  listeners: Set<() => void>;
  setOpen: (id: string, open: boolean) => void;
};

export function createInspectorStore(storage: StorageLike | null): InspectorStore {
  let text: string | null = null;
  try {
    text = storage?.getItem(INSPECTOR_STATE_KEY) ?? null;
  } catch {
    /* storage unavailable */
  }
  const store: InspectorStore = {
    state: parseInspectorState(text),
    listeners: new Set(),
    setOpen: (id, open) => {
      const next = setSectionOpen(store.state, id, open);
      if (next === store.state) return;
      store.state = next;
      try {
        storage?.setItem(INSPECTOR_STATE_KEY, serializeInspectorState(next));
      } catch {
        /* storage unavailable: kept in memory */
      }
      for (const cb of [...store.listeners]) cb();
    },
  };
  return store;
}

export function subscribeInspectorStore(store: InspectorStore, cb: () => void): () => void {
  store.listeners.add(cb);
  return () => {
    store.listeners.delete(cb);
  };
}

let appStore: InspectorStore | null = null;

/** The editor page's store (localStorage). */
export function getInspectorStore(): InspectorStore {
  if (!appStore) {
    let storage: StorageLike | null;
    try {
      storage = typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
      storage = null; // access denied
    }
    appStore = createInspectorStore(storage);
  }
  return appStore;
}

export function useInspectorState(store: InspectorStore = getInspectorStore()): InspectorState {
  return useSyncExternalStore(
    (cb) => subscribeInspectorStore(store, cb),
    () => store.state,
  );
}
