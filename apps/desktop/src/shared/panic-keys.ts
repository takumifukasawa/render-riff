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

/**
 * U04 (decision 0013): the show keys for the same two panics, next to P / K (which stay):
 * Cmd/Ctrl+. = bypass, Cmd/Ctrl+Shift+. = black. Matched on the physical key too (Shift+. is '>'
 * on US layouts: commands/chord.ts). Free in the keymap, CodeMirror's default keymap and the menu.
 */
export const PANIC_SHOW_KEY = '.';
export const PANIC_BYPASS_SHOW_LABEL = 'Cmd/Ctrl+.';
export const PANIC_BLACKOUT_SHOW_LABEL = 'Cmd/Ctrl+Shift+.';
export const PANIC_BYPASS_SHOW_PLAYWRIGHT = 'Control+Period';
export const PANIC_BLACKOUT_SHOW_PLAYWRIGHT = 'Control+Shift+Period';

/**
 * U08 (decision 0013 addendum "user try-out"): what the UI calls the two panics. The mode values
 * stay `bypass` / `blackout` (protocol, MIDI slot thirds, command ids `panic.bypass` /
 * `panic.blackout`); every user-visible text (buttons, command titles, console lines, the deck)
 * uses these names and descriptions.
 */
export const PANIC_NAMES = { off: 'Off', bypass: 'Safe', blackout: 'Blackout' } as const;
/** What each panic does, for tooltips and accessible descriptions. */
export const PANIC_DESCRIPTIONS = {
  bypass: 'user code and post effects off: the plain scene',
  blackout: 'the output goes black (everything keeps running underneath)',
} as const;
/** A panic mode's display name (`off` / `bypass` / `blackout`; anything else as it is). */
export const panicName = (mode: string): string =>
  (PANIC_NAMES as Record<string, string>)[mode] ?? mode;
