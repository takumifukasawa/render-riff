/**
 * SC03: the MIDI debug keymap's settings, an editor preference in the editor page's localStorage
 * (per machine, never in the scene document or project.json), like `rr.gameView`:
 *
 *   { "version": 1, "enabled": false, "keymap": null }
 *
 * `enabled` = the MIDI section's "Keyboard device" toggle (off by default); `keymap` = a custom
 * keymap (keymap.ts format) or null for the shipped default (keymap.default.json). An unknown
 * version or bad JSON falls back to the default; a bad keymap alone falls back to null.
 */
import { useSyncExternalStore } from 'react';
import type { StorageLike } from '../inspector/inspector-state';
import { parseMidiKeymap, type MidiKeymap } from './keymap';

export const KEYMAP_PREFS_KEY = 'rr.midiKeymap';
export const KEYMAP_PREFS_VERSION = 1;

export type KeymapPrefs = { version: 1; enabled: boolean; keymap: MidiKeymap | null };

export const DEFAULT_KEYMAP_PREFS: KeymapPrefs = Object.freeze({
  version: KEYMAP_PREFS_VERSION,
  enabled: false,
  keymap: null,
});

export function parseKeymapPrefs(text: string | null): KeymapPrefs {
  if (text === null) return DEFAULT_KEYMAP_PREFS;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return DEFAULT_KEYMAP_PREFS;
  }
  const r = raw as Partial<Record<keyof KeymapPrefs, unknown>> | null;
  if (!r || typeof r !== 'object' || r.version !== KEYMAP_PREFS_VERSION)
    return DEFAULT_KEYMAP_PREFS;
  const parsed = r.keymap == null ? null : parseMidiKeymap(r.keymap);
  return {
    version: KEYMAP_PREFS_VERSION,
    enabled: r.enabled === true,
    keymap: parsed?.ok ? parsed.keymap : null,
  };
}

export type KeymapPrefsStore = {
  state: KeymapPrefs;
  listeners: Set<() => void>;
  storage: StorageLike | null;
};

export function createKeymapPrefsStore(storage: StorageLike | null): KeymapPrefsStore {
  let text: string | null = null;
  try {
    text = storage?.getItem(KEYMAP_PREFS_KEY) ?? null;
  } catch {
    /* storage unavailable */
  }
  return { state: parseKeymapPrefs(text), listeners: new Set(), storage };
}

/** `keymap: null` = back to the shipped default. */
export function setKeymapPrefs(
  store: KeymapPrefsStore,
  patch: Partial<Pick<KeymapPrefs, 'enabled' | 'keymap'>>,
): void {
  const next: KeymapPrefs = { ...store.state, ...patch, version: KEYMAP_PREFS_VERSION };
  if (next.enabled === store.state.enabled && next.keymap === store.state.keymap) return;
  store.state = next;
  try {
    store.storage?.setItem(KEYMAP_PREFS_KEY, JSON.stringify(next));
  } catch {
    /* kept in memory */
  }
  for (const cb of [...store.listeners]) cb();
}

export function subscribeKeymapPrefs(store: KeymapPrefsStore, cb: () => void): () => void {
  store.listeners.add(cb);
  return () => void store.listeners.delete(cb);
}

let appStore: KeymapPrefsStore | null = null;

/** The editor page's store (localStorage). */
export function getKeymapPrefsStore(): KeymapPrefsStore {
  if (!appStore) {
    let storage: StorageLike | null;
    try {
      storage = globalThis.localStorage ?? null;
    } catch {
      storage = null;
    }
    appStore = createKeymapPrefsStore(storage);
  }
  return appStore;
}

export function useKeymapPrefs(store: KeymapPrefsStore = getKeymapPrefsStore()): KeymapPrefs {
  return useSyncExternalStore(
    (cb) => subscribeKeymapPrefs(store, cb),
    () => store.state,
  );
}
