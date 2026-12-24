/**
 * The editor window's title bar (U11, decision 0013 addendum; UI04, decision 0017). The kind is
 * decided in main (`editorFrameOptions`), handed to the page as `?titlebar=<kind>` and mirrored on
 * `<html data-titlebar>`; the CSS and the page's TitleBar read it.
 *
 * - `mac`: `titleBarStyle: 'hiddenInset'`; the traffic lights stay (OS window behaviours) inside
 *   the app header, which is the title bar (drag region); the OS menu bar stays.
 * - `win` / `linux`: frameless; the page draws a designed title bar (TitleBar: the in-window menu,
 *   a drag area, designed minimise / maximise / close buttons through the editor-only chrome IPC).
 * - `none`: no title bar of ours (background mode: frameless off-screen).
 */
export const TITLE_BAR_KINDS = ['none', 'mac', 'win', 'linux'] as const;
export type TitleBarKind = (typeof TITLE_BAR_KINDS)[number];

/**
 * One header row, in both layouts: the system buttons are centred in exactly this height (equal to
 * `--vj-size-header`, vj-tokens.css).
 */
export const TITLE_BAR_HEIGHT = 32;

/** macOS traffic lights: three 12 px buttons, 8 px apart, at x = 14 (centred vertically). */
export const TRAFFIC_LIGHT_POSITION = { x: 14, y: (TITLE_BAR_HEIGHT - 12) / 2 };

/** Width the header leaves free (px) for the system buttons: only the macOS traffic lights (left). */
export const TITLE_BAR_INSET: Record<TitleBarKind, { left: number; right: number }> = {
  none: { left: 0, right: 0 },
  mac: { left: 78, right: 0 },
  win: { left: 0, right: 0 },
  linux: { left: 0, right: 0 },
};

/** The kinds whose window is frameless and gets the page's own title bar. */
export const isDesignedTitleBar = (k: TitleBarKind): boolean => k === 'win' || k === 'linux';

/** `location.search` -> kind (anything unknown = no title bar merge). */
export function titleBarFromSearch(search: string): TitleBarKind {
  const k = new URLSearchParams(search).get('titlebar');
  return k === 'mac' || k === 'win' || k === 'linux' ? k : 'none';
}
