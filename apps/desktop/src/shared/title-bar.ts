/**
 * The editor window's title bar merged into the app header (U11, decision 0013 addendum). The
 * kind is decided in main (`editorFrameOptions`), handed to the page as `?titlebar=<kind>` and
 * mirrored on `<html data-titlebar>`; the CSS reserves the system buttons' width from it.
 */
export const TITLE_BAR_KINDS = ['none', 'mac', 'win'] as const;
export type TitleBarKind = (typeof TITLE_BAR_KINDS)[number];

/** One header row, in both layouts: the system buttons are centred in exactly this height. */
export const TITLE_BAR_HEIGHT = 40;

/** macOS traffic lights: three 12 px buttons, 8 px apart, at x = 14 (centred vertically). */
export const TRAFFIC_LIGHT_POSITION = { x: 14, y: (TITLE_BAR_HEIGHT - 12) / 2 };

/** Width the header leaves free (px) for the system buttons, left (macOS) / right (Windows). */
export const TITLE_BAR_INSET: Record<TitleBarKind, { left: number; right: number }> = {
  none: { left: 0, right: 0 },
  mac: { left: 78, right: 0 },
  // minimise / maximise / close are 46 px each (3 x 46 = 138) plus a hair of margin
  win: { left: 0, right: 140 },
};

/** Windows `titleBarOverlay` in the dark tokens (`--vj-panel`, `--vj-panel-fg`). */
export const TITLE_BAR_OVERLAY = {
  color: '#111318',
  symbolColor: '#d4d4d8',
  height: TITLE_BAR_HEIGHT,
} as const;

/** `location.search` -> kind (anything unknown = no title bar merge). */
export function titleBarFromSearch(search: string): TitleBarKind {
  const k = new URLSearchParams(search).get('titlebar');
  return k === 'mac' || k === 'win' ? k : 'none';
}
