/**
 * The manual borderless-fullscreen toggle key of the output window (T423, decision 0011 #5
 * amendment). ONE place for the chord; the output page's key handler, the operator panel tooltip
 * and the e2e specs derive from it.
 *
 * Cmd/Ctrl+Shift+F. Taken elsewhere: Cmd/Ctrl+Shift+P / K (panic), +C (stage-3 view), +L (layout),
 * +D (capture debug view); Cmd+Shift+3/4/5 are macOS screenshots; Cmd+Ctrl+F is macOS NATIVE
 * fullscreen (the app never uses it: the View menu's native item is unrelated to this toggle).
 * The key is handled on the OUTPUT page (it needs focus there; the editor's panel button does the
 * same from the editor).
 */
export const FULLSCREEN_KEY = 'f';
export const FULLSCREEN_LABEL = `Cmd/Ctrl+Shift+${FULLSCREEN_KEY.toUpperCase()}`;
/** Playwright chord (Control works as the modifier in the renderer). */
export const FULLSCREEN_PLAYWRIGHT = `Control+Shift+${FULLSCREEN_KEY.toUpperCase()}`;

export interface FullscreenKeyEvent {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}

/** Cmd/Ctrl+Shift+F (no Alt; Cmd+Ctrl+F without Shift is macOS native fullscreen and is left alone). */
export function isFullscreenToggleKey(e: FullscreenKeyEvent): boolean {
  if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.altKey) return false;
  return e.key.toLowerCase() === FULLSCREEN_KEY;
}
