/**
 * The vernia-ui theme root of the renderer (K1, decision 0041 #4 amended 2026-12-20): `<html>`
 * carries the class `vn` and the `--vn-*` variables, set once at renderer start (main.tsx), so every
 * vernia-ui part, including one that portals to `<body>`, finds its theme.
 *
 * Colours are vernia-ui's defaults. The size and face variables point at the desktop tokens, so a
 * vernia-ui part lines up with the kit parts and follows the look presets. They are written on
 * `<html>`, where the presets also write the `--vj-*` tokens, so the references resolve there; a
 * subtree that re-points a `--vj-*` token does not reach the `--vn-*` value (one control height,
 * no density levels, so nothing does today).
 */
import { applyTheme, createTheme, type ThemeTarget } from 'vernia-ui';

/** The desktop tokens that replace vernia-ui's size and face values. */
export const DESKTOP_THEME_VARS: Readonly<Record<string, string>> = {
  '--vn-font': 'var(--vj-font-ui)',
  '--vn-font-size': 'var(--vj-text-size)',
  '--vn-control-height': 'var(--vj-control-h)',
  '--vn-padding': 'var(--vj-space-2)',
  '--vn-radius': 'var(--vj-radius-control)',
  '--vn-ring-width': 'var(--vj-ring-w)',
};

/** vernia-ui's default colours; no optical offset (the kit fields centre their text without one). */
const THEME = createTheme({ opticalY: 0 });

/** Makes `el` (`document.documentElement`) the theme root with the desktop's sizes and face. */
export function applyDesktopTheme(el: ThemeTarget): void {
  applyTheme(el, THEME);
  for (const [name, value] of Object.entries(DESKTOP_THEME_VARS)) el.style.setProperty(name, value);
}
