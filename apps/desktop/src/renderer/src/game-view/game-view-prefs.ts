/**
 * EDITOR window, Game view tab (GV01, decision 0020): the size menu and the scale slider, an
 * editor preference in the page's localStorage (never in the scene document), like `rr.sceneView`:
 *
 *   { "version": 1, "size": "iphone", "scale": 0 }
 *
 * `size` = the menu entry (`iphone` = the iPhone camera aspect, today's behaviour: the output's
 * frame copied, no second render; the others make the output render the Main Camera a second time
 * for the tab only, decision 0020 addendum). `scale` = 0 for "fit" (the picture fitted in the tab)
 * or 1..8 (x the fitted size; the picture is panned when it overflows). An unknown version or a
 * bad value falls back to the default. Plain data + functions.
 */
import { useSyncExternalStore } from 'react';
import type { StorageLike } from '../inspector/inspector-state';
import type { Size } from '../host/render-resolution';

export const GAME_VIEW_PREFS_KEY = 'rr.gameView';
export const GAME_VIEW_PREFS_VERSION = 1;

export type GameViewSizeEntry = {
  id: string;
  label: string;
  /** free = the tab's pixel size; aspect = w:h fitted in the tab; resolution = exactly w x h. */
  kind: 'iphone' | 'free' | 'aspect' | 'resolution';
  w?: number;
  h?: number;
};

export const GAME_VIEW_SIZES: readonly GameViewSizeEntry[] = [
  { id: 'iphone', label: 'iPhone Camera', kind: 'iphone' },
  { id: 'free', label: 'Free Aspect', kind: 'free' },
  { id: '16:9', label: '16:9', kind: 'aspect', w: 16, h: 9 },
  { id: '9:16', label: '9:16', kind: 'aspect', w: 9, h: 16 },
  { id: '4:3', label: '4:3', kind: 'aspect', w: 4, h: 3 },
  { id: '1920x1080', label: '1920x1080', kind: 'resolution', w: 1920, h: 1080 },
  { id: '1080x1920', label: '1080x1920', kind: 'resolution', w: 1080, h: 1920 },
];

export const DEFAULT_GAME_VIEW_SIZE = 'iphone';
/** 0 = fit; otherwise 1..8. */
export const GAME_VIEW_SCALE_MAX = 8;

export type GameViewPrefs = { version: 1; size: string; scale: number };

export const DEFAULT_GAME_VIEW_PREFS: GameViewPrefs = Object.freeze({
  version: GAME_VIEW_PREFS_VERSION,
  size: DEFAULT_GAME_VIEW_SIZE,
  scale: 0,
});

export const gameViewSizeEntry = (id: string): GameViewSizeEntry =>
  GAME_VIEW_SIZES.find((e) => e.id === id) ?? GAME_VIEW_SIZES[0]!;

const validScale = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= GAME_VIEW_SCALE_MAX;

export function parseGameViewPrefs(text: string | null): GameViewPrefs {
  if (text === null) return DEFAULT_GAME_VIEW_PREFS;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return DEFAULT_GAME_VIEW_PREFS;
  }
  const r = raw as Partial<GameViewPrefs> | null;
  if (!r || typeof r !== 'object' || r.version !== GAME_VIEW_PREFS_VERSION)
    return DEFAULT_GAME_VIEW_PREFS;
  const size =
    typeof r.size === 'string' && GAME_VIEW_SIZES.some((e) => e.id === r.size)
      ? r.size
      : DEFAULT_GAME_VIEW_SIZE;
  const scale = validScale(r.scale) ? (r.scale < 1 ? 0 : r.scale) : 0;
  return { version: GAME_VIEW_PREFS_VERSION, size, scale };
}

/**
 * What the output is asked to render for the tab (protocol `gameTab.preview`): null for the
 * default entry (the output's frame is copied), else the size at the tab's pixel size `tab`.
 */
export function previewRenderOf(
  id: string,
  tab: Size | null,
): { width: number; height: number; exact: boolean } | null {
  const e = gameViewSizeEntry(id);
  if (e.kind === 'iphone') return null;
  if (e.kind === 'resolution') return { width: e.w!, height: e.h!, exact: true };
  const t = tab ?? { width: 1920, height: 1080 };
  if (e.kind === 'free') return { width: t.width, height: t.height, exact: true };
  // the largest w:h inside the tab (the output fits it into its render preset)
  const k = Math.min(t.width / e.w!, t.height / e.h!);
  return {
    width: Math.max(1, Math.round(e.w! * k)),
    height: Math.max(1, Math.round(e.h! * k)),
    exact: false,
  };
}

export type GameViewPrefsStore = {
  state: GameViewPrefs;
  listeners: Set<() => void>;
  storage: StorageLike | null;
};

export function createGameViewPrefsStore(storage: StorageLike | null): GameViewPrefsStore {
  let text: string | null = null;
  try {
    text = storage?.getItem(GAME_VIEW_PREFS_KEY) ?? null;
  } catch {
    /* storage unavailable */
  }
  return { state: parseGameViewPrefs(text), listeners: new Set(), storage };
}

export function setGameViewPrefs(
  store: GameViewPrefsStore,
  patch: Partial<Pick<GameViewPrefs, 'size' | 'scale'>>,
): void {
  const next = parseGameViewPrefs(JSON.stringify({ ...store.state, ...patch }));
  if (next.size === store.state.size && next.scale === store.state.scale) return;
  store.state = next;
  try {
    store.storage?.setItem(GAME_VIEW_PREFS_KEY, JSON.stringify(next));
  } catch {
    /* kept in memory */
  }
  for (const cb of [...store.listeners]) cb();
}

export function subscribeGameViewPrefs(store: GameViewPrefsStore, cb: () => void): () => void {
  store.listeners.add(cb);
  return () => void store.listeners.delete(cb);
}

let appStore: GameViewPrefsStore | null = null;

/** The editor page's store (localStorage). */
export function getGameViewPrefsStore(): GameViewPrefsStore {
  if (!appStore) {
    let storage: StorageLike | null;
    try {
      storage = globalThis.localStorage ?? null;
    } catch {
      storage = null;
    }
    appStore = createGameViewPrefsStore(storage);
  }
  return appStore;
}

export function useGameViewPrefs(
  store: GameViewPrefsStore = getGameViewPrefsStore(),
): GameViewPrefs {
  return useSyncExternalStore(
    (cb) => subscribeGameViewPrefs(store, cb),
    () => store.state,
  );
}
