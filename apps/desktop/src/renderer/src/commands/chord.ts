/**
 * Key chords (U01): `'Mod+Shift+D'` parsing, matching against key events, labels and the
 * CodeMirror key syntax. Pure; no DOM.
 *
 * Modifiers: `Mod` (Cmd on macOS, Ctrl elsewhere), `Ctrl`, `Cmd` (= `Meta`), `Shift`, `Alt`
 * (= `Option`). The last part is the key (`event.key`, case-insensitive: `D`, `1`, `Enter`).
 *
 * macOS also accepts Ctrl for `Mod` when the chord names no Ctrl of its own (the behaviour before
 * U01, and how the e2e specs drive the app: Playwright presses Control).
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
  const key = parts.pop()?.trim().toLowerCase() ?? '';
  if (!key) throw new Error(`chord without a key: "${text}"`);
  const c: Chord = { mod: false, ctrl: false, meta: false, shift: false, alt: false, key };
  for (const p of parts) {
    const m = MODIFIERS[p.trim().toLowerCase()];
    if (!m) throw new Error(`unknown modifier "${p}" in chord "${text}"`);
    c[m] = true;
  }
  return c;
}

/** The physical key (`KeyboardEvent.code`) of a letter / digit chord key, else null. */
function codeOf(key: string): string | null {
  if (/^[a-z]$/.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  return null;
}

function modifiersMatch(c: Chord, e: KeyLike, platform: Platform): boolean {
  const meta = Boolean(e.metaKey);
  const ctrl = Boolean(e.ctrlKey);
  if (platform === 'mac') {
    if (c.mod && !c.ctrl && !c.meta) return meta || ctrl; // Ctrl works as Mod (see header)
    return meta === (c.mod || c.meta) && ctrl === c.ctrl;
  }
  return ctrl === (c.mod || c.ctrl) && meta === c.meta;
}

export function matchChord(c: Chord, e: KeyLike, platform: Platform): boolean {
  if (Boolean(e.shiftKey) !== c.shift || Boolean(e.altKey) !== c.alt) return false;
  if (!modifiersMatch(c, e, platform)) return false;
  if (e.key.toLowerCase() === c.key) return true;
  // macOS Alt turns the letter into another character (Alt+Shift+F = 'Ï'): use the physical key.
  return c.alt && e.code !== undefined && e.code === codeOf(c.key);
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
  key.length === 1 ? key.toUpperCase() : key[0]!.toUpperCase() + key.slice(1);

export function formatChord(c: Chord, platform: Platform): string {
  const parts: string[] = [];
  if (c.ctrl || (c.mod && platform === 'other')) parts.push('Ctrl');
  if (c.meta || (c.mod && platform === 'mac')) parts.push('Cmd');
  if (c.alt) parts.push(platform === 'mac' ? 'Option' : 'Alt');
  if (c.shift) parts.push('Shift');
  parts.push(keyLabel(c.key));
  return parts.join('+');
}

/** The CodeMirror `keymap` names for a chord (macOS: Cmd and Ctrl for Mod, as matchChord). */
export function codeMirrorKeys(c: Chord, platform: Platform): string[] {
  const key = c.key.length === 1 ? c.key : keyLabel(c.key);
  const base = `${c.shift ? 'Shift-' : ''}${c.alt ? 'Alt-' : ''}`;
  const variants: { ctrl: boolean; meta: boolean }[] = [];
  if (c.mod && platform === 'mac' && !c.ctrl && !c.meta) {
    variants.push({ ctrl: false, meta: true }, { ctrl: true, meta: false });
  } else if (platform === 'mac') {
    variants.push({ ctrl: c.ctrl, meta: c.mod || c.meta });
  } else {
    variants.push({ ctrl: c.mod || c.ctrl, meta: c.meta });
  }
  return variants.map((v) => `${base}${v.ctrl ? 'Ctrl-' : ''}${v.meta ? 'Meta-' : ''}${key}`);
}

export function platformFromNavigator(nav: { platform?: string } | undefined): Platform {
  return nav?.platform && /mac|iphone|ipad/i.test(nav.platform) ? 'mac' : 'other';
}
