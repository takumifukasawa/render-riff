/**
 * EDITOR window, Scene view tab (SC04): the move gizmo's settings, an editor setting (not in the
 * scene file) in the page's localStorage like `rr.hierarchy` / `rr.inspector`:
 *
 *   { "version": 1, "tool": "move", "space": "world", "snap": 0.25, "gizmos": true, "viewMode": "lit", "flags": {...} }
 *
 * `tool` (G401) = the transform tool (W Move / E Rotate / R Scale (SV02g), the toolbar), `space` = the gizmo's axes (world default; X key or the tab's toolbar toggles), `snap` = the
 * step while Cmd / Ctrl is held during a drag (the tab toolbar's Snap menu; SNAP_STEPS), `gizmos` =
the toolbar's Gizmos toggle (V401, default on): off hides the editor-only helpers (drawn by the
output, sent as scene setting `gizmos`) and this tab's transform gizmo overlay. `viewMode` / `flags`
 * (V402): the View Mode and Show Flags menus, sent as scene settings too (Scene view only). An
 * unknown version or a bad value falls back to the default. Plain data + functions.
 */
import { useSyncExternalStore } from 'react';
import type { StorageLike } from '../inspector/inspector-state';
import {
  DEFAULT_SHOW_FLAGS,
  isViewMode,
  mergeShowFlags,
  type ShowFlags,
  type ViewMode,
} from '../host/scene-settings';
import { DEFAULT_SNAP_STEP, type GizmoSpace } from './gizmo-math';

export const GIZMO_SETTINGS_KEY = 'rr.sceneView';
export const GIZMO_SETTINGS_VERSION = 1;
/** The snap steps offered (world units). */
export const SNAP_STEPS: readonly number[] = [0.05, 0.1, 0.25, 0.5, 1];

/** G401: the transform tool (W / E; SV02g: R = Scale). */
export type GizmoTool = 'move' | 'rotate' | 'scale';
export const GIZMO_TOOLS: readonly GizmoTool[] = ['move', 'rotate', 'scale'];
export const isGizmoTool = (v: unknown): v is GizmoTool =>
  typeof v === 'string' && (GIZMO_TOOLS as readonly string[]).includes(v);

export type GizmoSettings = {
  version: 1;
  tool: GizmoTool;
  space: GizmoSpace;
  snap: number;
  gizmos: boolean;
  /** V402: the View Mode menu (sent to the output as a scene setting). */
  viewMode: ViewMode;
  /** V402: the Show Flags menu (all on by default). */
  flags: ShowFlags;
};

export const DEFAULT_GIZMO_SETTINGS: GizmoSettings = Object.freeze({
  version: GIZMO_SETTINGS_VERSION,
  tool: 'move',
  space: 'world',
  snap: DEFAULT_SNAP_STEP,
  gizmos: true,
  viewMode: 'lit',
  flags: DEFAULT_SHOW_FLAGS,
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
  const tool = isGizmoTool(r.tool) ? r.tool : DEFAULT_GIZMO_SETTINGS.tool;
  const space = r.space === 'local' || r.space === 'world' ? r.space : DEFAULT_GIZMO_SETTINGS.space;
  const snap =
    typeof r.snap === 'number' && SNAP_STEPS.includes(r.snap)
      ? r.snap
      : DEFAULT_GIZMO_SETTINGS.snap;
  const gizmos = typeof r.gizmos === 'boolean' ? r.gizmos : DEFAULT_GIZMO_SETTINGS.gizmos;
  const viewMode = isViewMode(r.viewMode) ? r.viewMode : DEFAULT_GIZMO_SETTINGS.viewMode;
  const flags = mergeShowFlags(DEFAULT_SHOW_FLAGS, r.flags);
  return { version: GIZMO_SETTINGS_VERSION, tool, space, snap, gizmos, viewMode, flags };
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
  patch: Partial<Pick<GizmoSettings, 'tool' | 'space' | 'snap' | 'gizmos' | 'viewMode'>> & {
    /** Merged into the current flags. */
    flags?: Partial<ShowFlags>;
  },
): void {
  const next = parseGizmoSettings(
    JSON.stringify({
      ...store.state,
      ...patch,
      flags: { ...store.state.flags, ...patch.flags },
    }),
  );
  const cur = store.state;
  if (
    next.tool === cur.tool &&
    next.space === cur.space &&
    next.snap === cur.snap &&
    next.gizmos === cur.gizmos &&
    next.viewMode === cur.viewMode &&
    JSON.stringify(next.flags) === JSON.stringify(cur.flags)
  )
    return;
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
