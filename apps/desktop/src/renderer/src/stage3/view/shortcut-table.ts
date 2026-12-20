/**
 * Every keyboard shortcut the app binds while the stage-3 view is in use, as data: the in-view
 * hint is generated from it and a test asserts (a) no two entries claim the same chord and
 * (b) each entry is claimed by exactly the predicate that owns it (so a new binding that
 * collides fails a test instead of two handlers both firing).
 *
 * `mod` = Cmd (macOS) / Ctrl. `plain` entries apply only when no text field / editor has focus.
 */
import { STAGE3_TOGGLE_KEY } from '../../../../shared/stage3-toggle';

export interface ShortcutEntry {
  id: string;
  /** Lower-case key (`KeyboardEvent.key` lower-cased). */
  key: string;
  mod: boolean;
  shift: boolean;
  alt: boolean;
  /** Only outside text fields (unmodified keys). */
  plain: boolean;
  /** Text shown in the hint ("Cmd+Shift+L"; the Ctrl variant is implied). */
  label: string;
  /** What it does (hint). */
  action: string;
}

const e = (
  id: string,
  label: string,
  action: string,
  key: string,
  o: Partial<Pick<ShortcutEntry, 'mod' | 'shift' | 'alt'>> = {},
): ShortcutEntry => {
  const mod = o.mod ?? false;
  return {
    id,
    key,
    mod,
    shift: o.shift ?? false,
    alt: o.alt ?? false,
    plain: !mod,
    label,
    action,
  };
};

export const SHORTCUTS: readonly ShortcutEntry[] = [
  e(
    'stage3.toggle',
    `Cmd+Shift+${STAGE3_TOGGLE_KEY.toUpperCase()}`,
    'open / close this view',
    STAGE3_TOGGLE_KEY,
    { mod: true, shift: true },
  ),
  // C401: the Main Camera's live camera (commands camera.next / camera.previous)
  e('stage3.viewSwitch.plain', 'V', 'next camera', 'v'),
  e('camera.next', 'Cmd+Shift+V', 'next camera (also in the editor)', 'v', {
    mod: true,
    shift: true,
  }),
  e('camera.previous', 'Cmd+Alt+Shift+V', 'previous camera', 'v', {
    mod: true,
    shift: true,
    alt: true,
  }),
  // C401: in the Game view these steer the live Orbit camera (Q / E / F: Scene view only)
  e('camera.dolly.in', 'W', 'orbit cam closer', 'w'),
  e('camera.dolly.out', 'S', 'orbit cam farther', 's'),
  e('camera.orbit.left', 'A', 'orbit cam left', 'a'),
  e('camera.orbit.right', 'D', 'orbit cam right', 'd'),
  e('camera.down', 'Q', 'scene cam down', 'q'),
  e('camera.up', 'E', 'scene cam up', 'e'),
  e('camera.reframe', 'F', 'scene cam: re-frame the phone', 'f'),
  e('stage3.placeCube', 'C', 'place cube', 'c'),
  e('stage3.cycleDebug', 'B', 'background debug view', 'b'),
  e('stage3.cycleOrientation', 'O', 'orientation mode (landscape / lock / 4-way)', 'o'),
  e('field.recenter', 'G', 'recenter field', 'g'),
  e('field.debug', 'H', 'field debug view', 'h'),
  e('editor.functionNext', 'Cmd+Shift+F', 'next editable function (+Alt: previous)', 'f', {
    mod: true,
    shift: true,
  }),
  e('capture.debug', 'Cmd+Shift+D', 'capture debug view', 'd', { mod: true, shift: true }),
  e('layout.toggle', 'Cmd+Shift+L', 'overlay / split layout', 'l', { mod: true, shift: true }),
];

/** Canonical chord id of an entry (what must be unique). */
export const chordOf = (s: ShortcutEntry): string =>
  `${s.mod ? 'mod+' : ''}${s.shift ? 'shift+' : ''}${s.alt ? 'alt+' : ''}${s.key}`;

/** The hint lines shown in the view (mouse + keys). */
export function shortcutHint(): string {
  const keys = SHORTCUTS.map((s) => `${s.label} ${s.action}`).join(' · ');
  return `drag orbit · wheel zoom (the live Orbit camera) · ${keys} · MIDI: learn in the MIDI panel (slots in midi/targets.config.json)`;
}
