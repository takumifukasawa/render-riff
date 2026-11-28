/**
 * EDITOR window, Scene view tab (SC04): the move gizmo's settings, an editor setting (not in the
 * scene file) in the page's localStorage like `rr.hierarchy` / `rr.inspector`:
 *
 *   { "version": 1, "space": "world", "snap": 0.25 }
 *
 * `space` = the gizmo's axes (world default; X key or the tab's toolbar toggles), `snap` = the
 * step while Cmd / Ctrl is held during a drag (the tab toolbar's Snap menu; SNAP_STEPS). An
 * unknown version or a bad value falls back to the default. Plain data + functions.
 */
import { useSyncExternalStore } from 'react';
import type { StorageLike } from '../inspector/inspector-state';
import { DEFAULT_SNAP_STEP, type GizmoSpace } from './gizmo-math';

export const GIZMO_SETTINGS_KEY = 'rr.sceneView';
export const GIZMO_SETTINGS_VERSION = 1;
/** The snap steps offered (world units). */
export const SNAP_STEPS: readonly number[] = [0.05, 0.1, 0.25, 0.5, 1];

export type GizmoSettings = { version: 1; space: GizmoSpace; snap: number };

export const DEFAULT_GIZMO_SETTINGS: GizmoSettings = Object.freeze({
  version: GIZMO_SETTINGS_VERSION,
  space: 'world',
  snap: DEFAULT_SNAP_STEP,
});

export function parseGizmoSettings(text: string | null): GizmoSettings {
  if (text === null) return DEFAULT_GIZMO_SETTINGS;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return DEFAULT_GIZMO_SETTINGS;
  }
  const r = raw as Partial<GizmoSettings> | null;
  if (!r || typeof r !== 'object' || r.version !== GIZMO_SETTINGS_VERSION)
    return DEFAULT_GIZMO_SETTINGS;
  const space = r.space === 'local' || r.space === 'world' ? r.space : DEFAULT_GIZMO_SETTINGS.space;
  const snap =
    typeof r.snap === 'number' && SNAP_STEPS.includes(r.snap)
      ? r.snap
      : DEFAULT_GIZMO_SETTINGS.snap;
  return { version: GIZMO_SETTINGS_VERSION, space, snap };
}

export type GizmoSettingsStore = {
  state: GizmoSettings;
  listeners: Set<() => void>;
  storage: StorageLike | null;
};

export function createGizmoSettingsStore(storage: StorageLike | null): GizmoSettingsStore {
  let text: string | null = null;
  try {
    text = storage?.getItem(GIZMO_SETTINGS_KEY) ?? null;
  } catch {
    /* storage unavailable */
  }
  return { state: parseGizmoSettings(text), listeners: new Set(), storage };
}

export function setGizmoSettings(
  store: GizmoSettingsStore,
  patch: Partial<Pick<GizmoSettings, 'space' | 'snap'>>,
): void {
  const next = parseGizmoSettings(JSON.stringify({ ...store.state, ...patch }));
  if (next.space === store.state.space && next.snap === store.state.snap) return;
  store.state = next;
  try {
    store.storage?.setItem(GIZMO_SETTINGS_KEY, JSON.stringify(next));
  } catch {
    /* kept in memory */
  }
  for (const cb of [...store.listeners]) cb();
}

export function subscribeGizmoSettings(store: GizmoSettingsStore, cb: () => void): () => void {
  store.listeners.add(cb);
  return () => void store.listeners.delete(cb);
}

let appStore: GizmoSettingsStore | null = null;

/** The editor page's store (localStorage). */
export function getGizmoSettingsStore(): GizmoSettingsStore {
  if (!appStore) {
    let storage: StorageLike | null;
    try {
      storage = typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
      storage = null;
    }
    appStore = createGizmoSettingsStore(storage);
  }
  return appStore;
}

export function useGizmoSettings(
  store: GizmoSettingsStore = getGizmoSettingsStore(),
): GizmoSettings {
  return useSyncExternalStore(
    (cb) => subscribeGizmoSettings(store, cb),
    () => store.state,
  );
}
