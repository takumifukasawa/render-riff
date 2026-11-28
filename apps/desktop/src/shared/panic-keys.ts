/**
 * The panic keys (decision 0011 #15, T410): ONE place for the chords. The renderer's keymap
 * (commands/keymap.ts: `panic.bypass` / `panic.blackout`), the in-app hints and the e2e specs
 * derive from it.
 *
 * Cmd/Ctrl+Shift+P = bypass toggle (plain scene: no post, no user passes),
 * Cmd/Ctrl+Shift+K = blackout toggle. Taken elsewhere: Cmd/Ctrl+Shift+C (stage-3 view),
 * Cmd/Ctrl+Shift+L (layout); Cmd+Shift+3/4/5 are macOS screenshots; the default menu uses
 * Cmd+Shift+R (force reload) and Cmd+Shift+Z (redo). Keys work while the editor has focus.
 */
export const PANIC_BYPASS_KEY = 'p';
export const PANIC_BLACKOUT_KEY = 'k';
export const PANIC_BYPASS_LABEL = `Cmd/Ctrl+Shift+${PANIC_BYPASS_KEY.toUpperCase()}`;
export const PANIC_BLACKOUT_LABEL = `Cmd/Ctrl+Shift+${PANIC_BLACKOUT_KEY.toUpperCase()}`;
/** Playwright chords (Control works as the modifier in the renderer). */
export const PANIC_BYPASS_PLAYWRIGHT = `Control+Shift+${PANIC_BYPASS_KEY.toUpperCase()}`;
export const PANIC_BLACKOUT_PLAYWRIGHT = `Control+Shift+${PANIC_BLACKOUT_KEY.toUpperCase()}`;
