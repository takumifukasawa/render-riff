/**
 * THE keymap (U01, decision 0013): every app-wide key of both windows, as data. A key only names a
 * command (commands/registry.ts); the window's dispatcher (window-commands.ts) runs it.
 *
 * How to add a key:
 * 1. Register the command where its state lives: `useCommand('area.action', 'Title', run)` in the
 *    window that owns it (or `registerCommand(getWindowCommands(), ...)` outside React).
 * 2. Add a row here: `{ key: 'Mod+Shift+X', command: 'area.action', windows: ['editor'] }`
 *    (chord syntax: commands/chord.ts; `args` is passed to the command's `run`).
 * 3. `keymap.test.ts` fails when the chord clashes with another row of the same window, or with a
 *    stage-3 view key (stage3/view/shortcut-table.ts); pick another chord.
 *
 * Rows without `when` work anywhere in the window, also while the code editor has focus (the
 * dispatcher listens in the capture phase, before CodeMirror). `when: 'editorFocus'` rows are
 * bound inside CodeMirror instead (editor/keymap.ts) and receive `{ text }` (the editor's text).
 * Not here: the stage-3 view's own keys (plain letters; view-local, they depend on
 * the camera mode and the focused element: stage3/view/input.ts) and the Electron menu's roles.
 */
import { FULLSCREEN_KEY } from '../../../shared/fullscreen-key';
import { PANIC_BLACKOUT_KEY, PANIC_BYPASS_KEY, PANIC_SHOW_KEY } from '../../../shared/panic-keys';
import { PROJECT_COMMANDS, PROJECT_KEYS } from '../../../shared/project-switch';
import { STAGE3_TOGGLE_KEY } from '../../../shared/stage3-toggle';

export type WindowKind = 'editor' | 'output';

export type KeymapEntry = {
  /** Chord, e.g. `Mod+Shift+D` (commands/chord.ts). */
  key: string;
  command: string;
  args?: unknown;
  /** The windows whose dispatcher binds the row. */
  windows: readonly WindowKind[];
  /** Only while the code editor has focus (bound inside CodeMirror). Default: the whole window. */
  when?: 'editorFocus';
  /**
   * TB5 / G3-5 / M3c: the command is enabled only while that panel has the focus. Such a row may share its
   * chord with a later row (`timeline.undo` before `scene.undo`): the dispatcher runs the first
   * enabled one, and the scene command is disabled inside the panel.
   */
  scope?: 'timeline' | 'vfx' | 'material';
  /**
   * SH2: Ctrl + this key (without Cmd) is a line-editing key: it is left to the command palette
   * while that has the focus, and on macOS to the code editor (`ctrlKeyIsForPage`).
   */
  ctrlForText?: true;
};

const up = (k: string) => k.toUpperCase();

export const KEYMAP: readonly KeymapEntry[] = [
  { key: 'Mod+Shift+L', command: 'layout.toggle', windows: ['editor'] },
  // U02: the named dock layouts (decision 0013); Mod+Shift+L stays the stage's overlay / split
  { key: 'F5', command: 'layout.toggleShowProduction', windows: ['editor'] },
  { key: 'Mod+Shift+F', command: 'function.next', windows: ['editor'] },
  { key: 'Mod+Alt+Shift+F', command: 'function.previous', windows: ['editor'] },
  // V02: the function keys proposed in decision 0013 (real Ctrl on macOS too: Cmd+Tab is the
  // system app switcher); Mod+Shift+F stays as the older chord
  { key: 'Ctrl+Tab', command: 'function.next', windows: ['editor'] },
  { key: 'Ctrl+Shift+Tab', command: 'function.previous', windows: ['editor'] },
  // SC03: the scene document (hierarchy/scene-edit-commands.ts). Each command is disabled where the
  // key means something else, so the key is left to the page: undo / redo in the code editor
  // (CodeMirror's own history) and in text fields; delete / duplicate / rename outside the
  // Hierarchy panel (Mod+D = CodeMirror's select-next, Backspace in a field).
  // K401: the command palette (decision 0015 Q66). Free in CodeMirror's keymaps (macOS Ctrl-k is
  // its own delete-to-line-end, but the dispatcher binds in the capture phase first) and not an
  // Electron menu accelerator; the output window has no palette.
  { key: 'Mod+K', command: 'palette.toggle', windows: ['editor'] },
  // TB5 (decision 0029 §7): the Timeline panel's keys, enabled only while it has the focus
  // (timeline/commands.ts); they come before the scene rows that share a chord (Mod+Z, Delete).
  { key: 'Mod+Z', command: 'timeline.undo', windows: ['editor'], scope: 'timeline' },
  { key: 'Mod+Shift+Z', command: 'timeline.redo', windows: ['editor'], scope: 'timeline' },
  { key: 'Delete', command: 'timeline.deleteSelection', windows: ['editor'], scope: 'timeline' },
  { key: 'Backspace', command: 'timeline.deleteSelection', windows: ['editor'], scope: 'timeline' },
  // CA7 (0037 §5, §8): on an event row K adds a marker; Enter edits the selected one; Mod+C / Mod+V
  // copy / paste markers. Enabled only with markers to act on, so the rows after them keep the keys.
  { key: 'K', command: 'timeline.addMarker', windows: ['editor'], scope: 'timeline' },
  { key: 'Enter', command: 'timeline.editMarker', windows: ['editor'], scope: 'timeline' },
  { key: 'Mod+C', command: 'timeline.copyMarkers', windows: ['editor'], scope: 'timeline' },
  { key: 'Mod+V', command: 'timeline.pasteMarkers', windows: ['editor'], scope: 'timeline' },
  // KC2: Mod+C / Mod+V / Mod+D act on keys when keys are selected (copy, duplicate) or the key
  // clipboard holds keys (paste); else the clip rows below run
  { key: 'Mod+C', command: 'timeline.copyKeys', windows: ['editor'], scope: 'timeline' },
  { key: 'Mod+V', command: 'timeline.pasteKeys', windows: ['editor'], scope: 'timeline' },
  { key: 'Mod+D', command: 'timeline.duplicateKeys', windows: ['editor'], scope: 'timeline' },
  { key: 'K', command: 'timeline.addKey', windows: ['editor'], scope: 'timeline' },
  {
    key: 'ArrowLeft',
    command: 'timeline.stepFrame',
    args: { delta: -1 },
    windows: ['editor'],
    scope: 'timeline',
  },
  {
    key: 'ArrowRight',
    command: 'timeline.stepFrame',
    args: { delta: 1 },
    windows: ['editor'],
    scope: 'timeline',
  },
  { key: 'Home', command: 'timeline.goToStart', windows: ['editor'], scope: 'timeline' },
  { key: 'End', command: 'timeline.goToEnd', windows: ['editor'], scope: 'timeline' },
  // CE6 (0033 D11 / D13): F frames the selected keys in Curves, else (disabled there) the whole
  // timeline; A frames every curve (Curves only); Mod+[ / Mod+] go to the previous / next key.
  // T opens the tangent / interpolation menu of the selected keys (CE5c, 0033 D11).
  { key: 'F', command: 'timeline.frameSelection', windows: ['editor'], scope: 'timeline' },
  { key: 'F', command: 'timeline.frameAll', windows: ['editor'], scope: 'timeline' },
  { key: 'A', command: 'timeline.frameAllCurves', windows: ['editor'], scope: 'timeline' },
  { key: 'T', command: 'timeline.tangentMenu', windows: ['editor'], scope: 'timeline' },
  {
    key: 'Mod+[',
    command: 'timeline.goToKey',
    args: { delta: -1 },
    windows: ['editor'],
    scope: 'timeline',
  },
  {
    key: 'Mod+]',
    command: 'timeline.goToKey',
    args: { delta: 1 },
    windows: ['editor'],
    scope: 'timeline',
  },
  // CL2 (decision 0035 §4, AE-style): the clip keys. Mod+Shift+D shadows captureDebug.toggle only
  // while the panel has the focus (the row comes first; outside it the global row runs).
  { key: 'Mod+Shift+D', command: 'timeline.splitClip', windows: ['editor'], scope: 'timeline' },
  { key: 'Alt+[', command: 'timeline.trimClipStart', windows: ['editor'], scope: 'timeline' },
  { key: 'Alt+]', command: 'timeline.trimClipEnd', windows: ['editor'], scope: 'timeline' },
  { key: 'Mod+D', command: 'timeline.duplicateClip', windows: ['editor'], scope: 'timeline' },
  { key: 'Mod+C', command: 'timeline.copyClip', windows: ['editor'], scope: 'timeline' },
  { key: 'Mod+V', command: 'timeline.pasteClip', windows: ['editor'], scope: 'timeline' },
  // CA6 (decision 0037 §4): Mod+B switches Frames | Beats (needs a tempo), Mod+Shift+B puts bar 1
  // beat 1 on the playhead (plain B is the stage-3 view's background debug key)
  {
    key: 'Mod+B',
    command: 'timeline.setTimeUnit',
    args: { unit: 'toggle' },
    windows: ['editor'],
    scope: 'timeline',
  },
  {
    key: 'Mod+Shift+B',
    command: 'timeline.tempoAtPlayhead',
    windows: ['editor'],
    scope: 'timeline',
  },
  // CA5 (decision 0037 §2.5): Mute of the audio, per editor session
  { key: 'Mod+Shift+M', command: 'timeline.toggleMute', windows: ['editor'], scope: 'timeline' },
  { key: 'Space', command: 'timeline.playPause', windows: ['editor'], scope: 'timeline' },
  // G3-5 (plan g3-vfx-stack-ui.md): the VFX panel's keys, enabled only while it has the focus
  // (vfx-stack/commands.ts); like the timeline rows they come before the scene rows of a chord.
  { key: 'Mod+Z', command: 'vfx.undo', windows: ['editor'], scope: 'vfx' },
  { key: 'Mod+Shift+Z', command: 'vfx.redo', windows: ['editor'], scope: 'vfx' },
  { key: 'Alt+ArrowUp', command: 'vfx.moveUp', windows: ['editor'], scope: 'vfx' },
  { key: 'Alt+ArrowDown', command: 'vfx.moveDown', windows: ['editor'], scope: 'vfx' },
  { key: 'Delete', command: 'vfx.remove', windows: ['editor'], scope: 'vfx' },
  { key: 'Backspace', command: 'vfx.remove', windows: ['editor'], scope: 'vfx' },
  { key: 'Mod+D', command: 'vfx.duplicate', windows: ['editor'], scope: 'vfx' },
  { key: 'Space', command: 'vfx.toggleEnabled', windows: ['editor'], scope: 'vfx' },
  // M3c: the material file the Inspector shows, while the focus is there (material-editor/)
  { key: 'Mod+Z', command: 'material.undo', windows: ['editor'], scope: 'material' },
  { key: 'Mod+Shift+Z', command: 'material.redo', windows: ['editor'], scope: 'material' },
  { key: 'Mod+Z', command: 'scene.undo', windows: ['editor'] },
  { key: 'Mod+Shift+Z', command: 'scene.redo', windows: ['editor'] },
  { key: 'Delete', command: 'scene.delete', windows: ['editor'] },
  { key: 'Backspace', command: 'scene.delete', windows: ['editor'] },
  { key: 'Mod+D', command: 'scene.duplicate', windows: ['editor'] },
  { key: 'F2', command: 'scene.rename', windows: ['editor'] },
  // FX1 (decision 0034 §2): Escape clears the selection (the Inspector then shows the scene settings)
  { key: 'Escape', command: 'scene.deselect', windows: ['editor'] },
  // C401: the Main Camera's live camera (hierarchy/camera-commands.ts; plain V is the stage-3
  // view's own key, stage3/view/input.ts). Was the phone / free switch (`stage3.input` viewSwitch).
  { key: 'Mod+Shift+V', command: 'camera.next', windows: ['editor'] },
  { key: 'Mod+Alt+Shift+V', command: 'camera.previous', windows: ['editor'] },
  // C403 Restart (ui/restart-commands.ts): Mod+R / Mod+Shift+R are the Electron menu's reload /
  // force reload, plain R is free for the stage-3 view; Mod+Alt+R is in no menu, no CodeMirror
  // keymap and no stage-3 key. Both windows: a show may have the output focused.
  { key: 'Mod+Alt+R', command: 'scene.restart', windows: ['editor', 'output'] },
  // P404 Play / Stop (play/play-commands.ts; Unity's Cmd/Ctrl+P): Mod+P is in no menu and
  // no stage-3 key (Mod+Shift+P is the Safe panic). Ctrl+P is "line up" in the palette and in
  // CodeMirror's macOS keymap, so it is left to them there (SH2). Mod+Alt+P = Play Standalone. Stop = Mod+P again (no key of its own). Both windows, like Restart.
  { key: 'Mod+P', command: 'play.toggle', windows: ['editor', 'output'], ctrlForText: true },
  { key: 'Mod+Alt+P', command: 'play.standalone', windows: ['editor', 'output'] },
  // PJ02 (File menu, decision 0016): Mod+O / Mod+Shift+N are no stage-3 keys; the menu
  // items only display them (registerAccelerator: false), this row performs them. Ctrl+O is "split
  // line" in CodeMirror's macOS keymap and is left to it there (SH2).
  { key: PROJECT_KEYS.new, command: PROJECT_COMMANDS.new, windows: ['editor'] },
  {
    key: PROJECT_KEYS.open,
    command: PROJECT_COMMANDS.open,
    windows: ['editor'],
    ctrlForText: true,
  },
  { key: 'Mod+Enter', command: 'editor.apply', windows: ['editor'], when: 'editorFocus' },
  { key: 'Mod+S', command: 'editor.save', windows: ['editor'], when: 'editorFocus' },
  { key: 'Mod+Shift+D', command: 'captureDebug.toggle', windows: ['editor', 'output'] },
  {
    key: `Mod+Shift+${up(STAGE3_TOGGLE_KEY)}`,
    command: 'stage3.toggle',
    windows: ['editor', 'output'],
  },
  {
    key: `Mod+Shift+${up(PANIC_BYPASS_KEY)}`,
    command: 'panic.bypass',
    windows: ['editor', 'output'],
  },
  {
    key: `Mod+Shift+${up(PANIC_BLACKOUT_KEY)}`,
    command: 'panic.blackout',
    windows: ['editor', 'output'],
  },
  // U04: the show keys for the same panics (decision 0013): Cmd/Ctrl+. bypass, +Shift black
  { key: `Mod+${PANIC_SHOW_KEY}`, command: 'panic.bypass', windows: ['editor', 'output'] },
  { key: `Mod+Shift+${PANIC_SHOW_KEY}`, command: 'panic.blackout', windows: ['editor', 'output'] },
  // Output window only (it needs focus there; the editor's panel button does the same).
  {
    key: `Mod+Shift+${up(FULLSCREEN_KEY)}`,
    command: 'output.toggleFullscreen',
    windows: ['output'],
  },
];

export function keymapFor(kind: WindowKind, keymap = KEYMAP): readonly KeymapEntry[] {
  return keymap.filter((e) => e.windows.includes(kind));
}
