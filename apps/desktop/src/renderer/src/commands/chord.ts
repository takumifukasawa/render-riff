/**
 * Key chords (U01): `'Mod+Shift+D'` parsing, matching against key events, labels and the
 * CodeMirror key syntax. Pure; no DOM.
 *
 * Modifiers: `Mod` (Cmd on macOS, Ctrl elsewhere), `Ctrl`, `Cmd` (= `Meta`), `Shift`, `Alt`
 * (= `Option`). The last part is the key (`event.key`, case-insensitive: `D`, `1`, `Enter`, `.`, `ArrowLeft`, `Home`; `Space` for the space bar).
 *
 * `Mod` alone is satisfied by either Cmd or Ctrl on every platform (the behaviour before U01, and
 * how the e2e specs drive the app: Playwright presses Control on macOS). The platform picks the
 * label and what `Mod` means next to an explicit `Ctrl` / `Cmd` (`Mod+Ctrl+F` on macOS = Cmd+Ctrl).
 */

export type Platform = 'mac' | 'other';

export type Chord = {
  mod: boolean;
  ctrl: boolean;
  meta: boolean;
  shift: boolean;
  alt: boolean;
  /** Lower-cased `KeyboardEvent.key`. */
  key: string;
};

export type KeyLike = {
  key: string;
  code?: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
};

const MODIFIERS: Record<string, keyof Omit<Chord, 'key'>> = {
  mod: 'mod',
  ctrl: 'ctrl',
  control: 'ctrl',
  cmd: 'meta',
  meta: 'meta',
  shift: 'shift',
  alt: 'alt',
  option: 'alt',
};

export function parseChord(text: string): Chord {
  const parts = text.split('+');
  const raw = parts.pop()?.trim().toLowerCase() ?? '';
  const key = raw === 'space' ? ' ' : raw; // TB5: `event.key` of the space bar is ' '
  if (!key) throw new Error(`chord without a key: "${text}"`);
  const c: Chord = { mod: false, ctrl: false, meta: false, shift: false, alt: false, key };
  for (const p of parts) {
    const m = MODIFIERS[p.trim().toLowerCase()];
    if (!m) throw new Error(`unknown modifier "${p}" in chord "${text}"`);
    c[m] = true;
  }
  return c;
}

/** Punctuation chord keys and their physical key (U04: `Mod+Shift+.` = Black). */
const PUNCTUATION_CODES: Record<string, string> = {
  '.': 'Period',
  ',': 'Comma',
  '/': 'Slash',
  '[': 'BracketLeft',
  ']': 'BracketRight',
};

/** The physical key (`KeyboardEvent.code`) of a letter / digit / punctuation chord key, else null. */
function codeOf(key: string): string | null {
  if (/^[a-z]$/.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  return PUNCTUATION_CODES[key] ?? null;
}

function modifiersMatch(c: Chord, e: KeyLike, platform: Platform): boolean {
  const meta = Boolean(e.metaKey);
  const ctrl = Boolean(e.ctrlKey);
  if (c.mod && !c.ctrl && !c.meta) return meta || ctrl; // see the header
  const wantMeta = c.meta || (c.mod && platform === 'mac');
  const wantCtrl = c.ctrl || (c.mod && platform === 'other');
  return meta === wantMeta && ctrl === wantCtrl;
}

export function matchChord(c: Chord, e: KeyLike, platform: Platform): boolean {
  if (Boolean(e.shiftKey) !== c.shift || Boolean(e.altKey) !== c.alt) return false;
  if (!modifiersMatch(c, e, platform)) return false;
  if (e.key.toLowerCase() === c.key) return true;
  // macOS Alt turns the letter into another character (Alt+Shift+F = 'Ï'), and Shift turns
  // punctuation into another one (Shift+. = '>' on US layouts): use the physical key.
  const shifted = c.shift && c.key in PUNCTUATION_CODES;
  return (c.alt || shifted) && e.code !== undefined && e.code === codeOf(c.key);
}

/** True when one key press can match both chords (the keymap's clash test). */
export function chordsOverlap(a: Chord, b: Chord, platform: Platform): boolean {
  if (a.key !== b.key || a.shift !== b.shift || a.alt !== b.alt) return false;
  for (const metaKey of [false, true])
    for (const ctrlKey of [false, true]) {
      const e = { key: a.key, metaKey, ctrlKey, shiftKey: a.shift, altKey: a.alt };
      if (matchChord(a, e, platform) && matchChord(b, e, platform)) return true;
    }
  return false;
}

const keyLabel = (key: string): string =>
  key === ' '
    ? 'Space'
    : key.length === 1
      ? key.toUpperCase()
      : key[0]!.toUpperCase() + key.slice(1);

export function formatChord(c: Chord, platform: Platform): string {
  const parts: string[] = [];
  if (c.ctrl || (c.mod && platform === 'other')) parts.push('Ctrl');
  if (c.meta || (c.mod && platform === 'mac')) parts.push('Cmd');
  if (c.alt) parts.push(platform === 'mac' ? 'Option' : 'Alt');
  if (c.shift) parts.push('Shift');
  parts.push(keyLabel(c.key));
  return parts.join('+');
}

/** The CodeMirror `keymap` names for a chord (`Mod` alone: a Cmd and a Ctrl binding, as matchChord). */
export function codeMirrorKeys(c: Chord, platform: Platform): string[] {
  const key = c.key.length === 1 ? c.key : keyLabel(c.key);
  const base = `${c.shift ? 'Shift-' : ''}${c.alt ? 'Alt-' : ''}`;
  const variants: { ctrl: boolean; meta: boolean }[] =
    c.mod && !c.ctrl && !c.meta
      ? [
          { ctrl: false, meta: true },
          { ctrl: true, meta: false },
        ]
      : [
          {
            ctrl: c.ctrl || (c.mod && platform === 'other'),
            meta: c.meta || (c.mod && platform === 'mac'),
          },
        ];
  return variants.map((v) => `${base}${v.ctrl ? 'Ctrl-' : ''}${v.meta ? 'Meta-' : ''}${key}`);
}

export function platformFromNavigator(nav: { platform?: string } | undefined): Platform {
  return nav?.platform && /mac|iphone|ipad/i.test(nav.platform) ? 'mac' : 'other';
}
