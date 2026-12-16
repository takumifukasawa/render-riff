/**
 * UL2a5: the modifier keys of the next inputs, following Tweeq (baku89.github.io/tweeq,
 * components.html / features.html). One keymap shared by every input; the keys are accelerators
 * on top of visible, non-verbal controls (research doc section 7), never the only way.
 *
 * - While dragging (every drag-to-tweak input): Shift = x10, Alt / Option = x0.1, Q = snap to the
 *   snap step. Control (pressed after the drag started) freezes the vertical speed where it is, Shift /
 *   Alt multiply on top, and its release re-bases the vertical origin (UL2d3, model speedAt). They multiply with the continuous vertical speed and are read mid-drag
 *   (`attachDragKeys` listens on window during the drag only).
 * - Focused number field: ↑ / ↓ = ±1 step, Shift = ± snap step, Alt / Option = ±0.1 step,
 *   Cmd+= (Ctrl+= off macOS) = expression mode.
 * - Colour drag in the field (variant B): Shift or H = hue, S = saturation, V = value, Alt or
 *   A = alpha, R / G / B = red / green / blue; the last held key wins, keyup falls back.
 * - Kinds still to come (UL2b..d; data only for now): Position X / 0 and Y / 1 constrain the axis;
 *   Angle A absolute, R relative, Shift or Q snap; Time H / M / S / F pick the unit, Q only the
 *   selected unit; Checkbox T Y 1 P = on, F N 0 M = off.
 *
 * Keys are identified by `keyId`: physical letter / digit (`code`) first, so Option+Q on macOS
 * (key "œ") is still "q"; modifiers become "shift" / "alt" / "meta" / "control".
 */

/** The part of a KeyboardEvent / PointerEvent this module reads. */
export type KeyLike = {
  key: string;
  code?: string;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
};
export type ModifierState = Pick<KeyLike, 'shiftKey' | 'altKey' | 'metaKey' | 'ctrlKey'>;

// ---------- platform ----------

export type Platform = 'mac' | 'windows' | 'other';

type NavigatorLike = {
  platform?: string;
  userAgent?: string;
  userAgentData?: { platform?: string };
};

/** The platform from the navigator (Windows portability: Alt vs Option, Ctrl vs Cmd). */
export function detectPlatform(nav: NavigatorLike | undefined = globalThis.navigator): Platform {
  const s = `${nav?.userAgentData?.platform ?? ''} ${nav?.platform ?? ''} ${nav?.userAgent ?? ''}`;
  if (/mac|iphone|ipad/i.test(s)) return 'mac';
  if (/win/i.test(s)) return 'windows';
  return 'other';
}

/** Names of the keys for tips (title / aria only; never drawn). */
export function keyNames(platform: Platform): { alt: string; command: string } {
  return platform === 'mac' ? { alt: 'Option', command: 'Cmd' } : { alt: 'Alt', command: 'Ctrl' };
}

/** The platform's command modifier is down (Cmd on macOS, Ctrl elsewhere). */
export const commandDown = (e: ModifierState, platform: Platform): boolean =>
  platform === 'mac' ? e.metaKey === true : e.ctrlKey === true;

// ---------- key identity ----------

const MODIFIER_IDS: Record<string, string> = {
  Shift: 'shift',
  Alt: 'alt',
  Meta: 'meta',
  Control: 'control',
};

/** A layout-stable id: a letter or digit from `code` when there is one, else the key lowercased. */
export function keyId(e: KeyLike): string {
  const mod = MODIFIER_IDS[e.key];
  if (mod) return mod;
  const m = /^(?:Key([A-Z])|Digit(\d)|Numpad(\d))$/.exec(e.code ?? '');
  if (m) return (m[1] ?? m[2] ?? m[3]!).toLowerCase();
  if (e.code === 'Equal') return '=';
  return e.key.toLowerCase();
}

// ---------- held keys (during a drag) ----------

/** Key ids held down, oldest first. */
export type HeldKeys = readonly string[];

const without = (held: HeldKeys, id: string) => held.filter((k) => k !== id);

/** Make shift / alt follow the event's modifier flags (a keyup outside the window is lost). */
export function syncModifiers(held: HeldKeys, e: ModifierState): HeldKeys {
  let out = held;
  for (const [id, down] of [
    ['shift', e.shiftKey],
    ['alt', e.altKey],
  ] as const) {
    if (down === undefined) continue;
    if (down && !out.includes(id)) out = [...out, id];
    else if (!down && out.includes(id)) out = without(out, id);
  }
  return out;
}

/** The held keys at a press: the modifiers it carries. */
export const heldAtPress = (e: ModifierState): HeldKeys => syncModifiers([], e);

/** The held keys after a keydown / keyup. A repeated keydown keeps the key's place. */
export function applyKeyEvent(held: HeldKeys, type: 'keydown' | 'keyup', e: KeyLike): HeldKeys {
  const id = keyId(e);
  let out: HeldKeys;
  if (type === 'keydown') out = held.includes(id) ? held : [...held, id];
  else out = without(held, id);
  // the flags win over the key itself (keydown of Shift has shiftKey true, its keyup false)
  return syncModifiers(out, e);
}

// ---------- drag scale ----------

export const SCALE_UP_KEY = 'shift';
export const SCALE_DOWN_KEY = 'alt';
export const SNAP_KEY = 'q';

export type DragScale = {
  /** log10 of the key multiplier: +1 Shift (x10), -1 Alt (x0.1), 0 both or neither */
  exp: number;
  /** Q held: snap to the snap step */
  snap: boolean;
};

/** The key part of a drag's speed. It multiplies the vertical speed (adds to its exponent). */
export function dragScale(held: HeldKeys, opts: { scaleKeys?: boolean } = {}): DragScale {
  const scale = opts.scaleKeys ?? true;
  const exp = scale
    ? (held.includes(SCALE_UP_KEY) ? 1 : 0) - (held.includes(SCALE_DOWN_KEY) ? 1 : 0)
    : 0;
  return { exp: exp === 0 ? 0 : exp, snap: held.includes(SNAP_KEY) };
}

export const scaleFactor = (s: DragScale): number => 10 ** s.exp;

/** Attach keydown / keyup / blur listeners (on window during a drag); returns the detach. */
export function attachDragKeys(
  target: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>,
  initial: HeldKeys,
  onChange: (held: HeldKeys) => void,
): () => void {
  let held = initial;
  const set = (next: HeldKeys) => {
    if (next.length === held.length && next.every((k, i) => k === held[i])) return;
    held = next;
    onChange(held);
  };
  const down = (e: Event) => set(applyKeyEvent(held, 'keydown', e as unknown as KeyLike));
  const up = (e: Event) => set(applyKeyEvent(held, 'keyup', e as unknown as KeyLike));
  const blur = () => set([]);
  target.addEventListener('keydown', down);
  target.addEventListener('keyup', up);
  target.addEventListener('blur', blur);
  return () => {
    target.removeEventListener('keydown', down);
    target.removeEventListener('keyup', up);
    target.removeEventListener('blur', blur);
  };
}

// ---------- focused number field ----------

export type FocusKeyAction =
  { kind: 'step'; dir: 1 | -1; size: 'step' | 'snap' | 'fine' } | { kind: 'expression' };

/** Multiplier of the ±1 step for `size: 'fine'` (Alt / Option + ↑ ↓). */
export const FINE_STEP = 0.1;

/** The size of a focused arrow-key step: Shift = snap interval, Alt / Option = fine (x0.1). */
export const focusStepSize = (e: ModifierState): 'step' | 'snap' | 'fine' =>
  e.shiftKey ? 'snap' : e.altKey ? 'fine' : 'step';

/** What a keydown on a focused (not dragging, not typing) number field does, or null. */
export function numberFocusKey(e: KeyLike, platform: Platform): FocusKeyAction | null {
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    const dir = e.key === 'ArrowUp' ? 1 : -1;
    return { kind: 'step', dir, size: focusStepSize(e) };
  }
  if (keyId(e) === '=' && commandDown(e, platform)) return { kind: 'expression' };
  return null;
}

// ---------- colour channel (variant B) ----------

export type ColorKeyChannel = 'h' | 's' | 'v' | 'a' | 'r' | 'g' | 'b';

export const COLOR_CHANNEL_KEYS: Readonly<Record<string, ColorKeyChannel>> = {
  shift: 'h',
  h: 'h',
  s: 's',
  v: 'v',
  alt: 'a',
  a: 'a',
  r: 'r',
  g: 'g',
  b: 'b',
};

/** The channel the last held channel key picks, or null (then the pointer's choice applies). */
export function heldColorChannel(held: HeldKeys): ColorKeyChannel | null {
  for (let i = held.length - 1; i >= 0; i--) {
    const ch = COLOR_CHANNEL_KEYS[held[i]!];
    if (ch) return ch;
  }
  return null;
}

// ---------- kinds to come (UL2b..d): the documented entries, data only ----------

export type PositionAxis = 'x' | 'y';
/** Position: held X / 0 constrains the drag to x, Y / 1 to y. */
export const POSITION_AXIS_KEYS: Readonly<Record<string, PositionAxis>> = {
  x: 'x',
  '0': 'x',
  y: 'y',
  '1': 'y',
};

export type AngleMode = 'absolute' | 'relative';
/** Angle: A = absolute (point at the angle), R = relative (rotate from the value). */
export const ANGLE_MODE_KEYS: Readonly<Record<string, AngleMode>> = {
  a: 'absolute',
  r: 'relative',
};
/** Angle: Shift or Q snaps the angle. */
export const ANGLE_SNAP_KEYS: readonly string[] = ['shift', SNAP_KEY];

export type TimeUnit = 'hour' | 'minute' | 'second' | 'frame';
/** Time: H / M / S / F pick the unit the drag changes; Q changes only the selected unit. */
export const TIME_UNIT_KEYS: Readonly<Record<string, TimeUnit>> = {
  h: 'hour',
  m: 'minute',
  s: 'second',
  f: 'frame',
};
export const TIME_ONLY_UNIT_KEY = SNAP_KEY;

/** Checkbox: T Y 1 P = on, F N 0 M = off. */
export const CHECKBOX_KEYS: Readonly<Record<string, boolean>> = {
  t: true,
  y: true,
  '1': true,
  p: true,
  f: false,
  n: false,
  '0': false,
  m: false,
};

const lastMapped = <T>(held: HeldKeys, map: Readonly<Record<string, T>>): T | null => {
  for (let i = held.length - 1; i >= 0; i--) {
    const v = map[held[i]!];
    if (v !== undefined) return v;
  }
  return null;
};

export const heldPositionAxis = (held: HeldKeys) => lastMapped(held, POSITION_AXIS_KEYS);
export const heldAngleMode = (held: HeldKeys) => lastMapped(held, ANGLE_MODE_KEYS);
export const angleSnapHeld = (held: HeldKeys) => ANGLE_SNAP_KEYS.some((k) => held.includes(k));
export const heldTimeUnit = (held: HeldKeys) => lastMapped(held, TIME_UNIT_KEYS);
/** A keydown on a focused checkbox: the value it sets, or null. */
export const checkboxKey = (e: KeyLike): boolean | null => CHECKBOX_KEYS[keyId(e)] ?? null;
