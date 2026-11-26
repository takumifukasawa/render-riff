/**
 * The key that opens / closes the stage-3 view: ONE place. input.ts (the key handler), the app
 * menu accelerator (main/menu.ts), the in-view hint (shortcut-table.ts) and the e2e specs all
 * derive from it. Cmd+Shift+3 is the macOS screenshot chord; Cmd+Shift+L is the layout toggle.
 * Cmd+Shift+C was chosen on 2026-11-26 (spec 段階3の合意); change it here only.
 */
export const STAGE3_TOGGLE_KEY = 'c';
export const STAGE3_TOGGLE_ACCELERATOR = `CmdOrCtrl+Shift+${STAGE3_TOGGLE_KEY.toUpperCase()}`;
/** Display text (hints, notices). */
export const STAGE3_TOGGLE_LABEL = `Cmd/Ctrl+Shift+${STAGE3_TOGGLE_KEY.toUpperCase()}`;
/** Playwright chord (Control works as the modifier in the renderer). */
export const STAGE3_TOGGLE_PLAYWRIGHT = `Control+Shift+${STAGE3_TOGGLE_KEY.toUpperCase()}`;
