/**
 * UI06 (decision 0017 addendum "the code overlay look"): the look of the code shown over the image
 * is edited per project and stored in `project.json` as `settings.look`. Missing key (an older
 * project) or a missing / invalid field = the Dense value, so every project opens with Dense.
 * The built-in presets (renderer `look/presets.ts`: Clear / Dense / Glow) are only starting
 * points that copy their values into this object. Sanitised like `settings.functionFiles`: known
 * keys only, each value checked and clamped, so a hand-edited file cannot inject CSS.
 * Plain data + functions; no fs (main/project-look.ts reads and writes the file).
 */

export const LOOK_KEY = 'look';

/** How the text is outlined: a fixed set, not free CSS (the value goes into a style property). */
export const TEXT_SHADOWS = ['none', 'dark', 'glow'] as const;
export type TextShadow = (typeof TEXT_SHADOWS)[number];

/** Every editable value of the code overlay look. */
export type Look = {
  /** Text colour, `#rrggbb`. */
  fg: string;
  /** Code font size in px. */
  fontSize: number;
  lineHeight: number;
  /** Background colour of each code line, `#rrggbb`, with `lineBgAlpha` 0..1. */
  lineBg: string;
  lineBgAlpha: number;
  textShadow: TextShadow;
  /** Opacity of the whole code layer, 0 (hidden) .. 1. */
  opacity: number;
};

export type LookKey = keyof Look;

/** Bounds of the numeric values (the editor sliders use the same ranges). */
export const LOOK_RANGES = {
  fontSize: { min: 8, max: 96, step: 1 },
  lineHeight: { min: 1, max: 3, step: 0.05 },
  lineBgAlpha: { min: 0, max: 1, step: 0.05 },
  opacity: { min: 0, max: 1, step: 0.05 },
} as const;

/** Dense: the default of every project (user, 2026-11-30). */
export const DEFAULT_LOOK: Readonly<Look> = {
  fg: '#f2f2f2',
  fontSize: 12,
  lineHeight: 1.3,
  lineBg: '#000000',
  lineBgAlpha: 0.8,
  textShadow: 'dark',
  opacity: 1,
};

export const LOOK_KEYS = Object.keys(DEFAULT_LOOK) as LookKey[];

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

type NumKey = keyof typeof LOOK_RANGES;

/** `v` clamped into the key's range and rounded to 2 decimals; not a finite number = undefined. */
export function clampLook(key: NumKey, v: unknown): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  const { min, max } = LOOK_RANGES[key];
  const n = Math.min(max, Math.max(min, v));
  return key === 'fontSize' ? Math.round(n) : Math.round(n * 100) / 100;
}

/**
 * The look of a raw value: each field that is valid is kept (numbers clamped into range), every
 * other field and every unknown key falls back to Dense. Not an object = Dense.
 */
export function sanitizeLook(raw: unknown): Look {
  const out: Look = { ...DEFAULT_LOOK };
  if (!isPlainObject(raw)) return out;
  if (typeof raw['fg'] === 'string' && HEX_RE.test(raw['fg'])) out.fg = raw['fg'].toLowerCase();
  if (typeof raw['lineBg'] === 'string' && HEX_RE.test(raw['lineBg']))
    out.lineBg = raw['lineBg'].toLowerCase();
  const ts = raw['textShadow'];
  if (TEXT_SHADOWS.includes(ts as TextShadow)) out.textShadow = ts as TextShadow;
  for (const k of ['fontSize', 'lineHeight', 'lineBgAlpha', 'opacity'] as const) {
    const n = clampLook(k, raw[k]);
    if (n !== undefined) out[k] = n;
  }
  return out;
}

/** The look of a project's settings (Dense when there is none). */
export const lookOf = (settings: Record<string, unknown>): Look => sanitizeLook(settings[LOOK_KEY]);

/** `settings` with the look replaced (other keys are kept). */
export function withLook(settings: Record<string, unknown>, look: Look): Record<string, unknown> {
  return { ...settings, [LOOK_KEY]: sanitizeLook(look) };
}

export const looksEqual = (a: Look, b: Look): boolean => LOOK_KEYS.every((k) => a[k] === b[k]);

const SHADOW_CSS: Record<TextShadow, string> = {
  none: 'none',
  dark: '0 0 2px rgb(0 0 0 / 0.9)',
  glow: '0 0 6px rgb(0 255 180 / 0.8), 0 0 1px #000',
};

const hexToRgb = (hex: string): string =>
  [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(' ');

/**
 * The `--vj-*` values (keys without the prefix) of a look, for the editor's CSS variables
 * (`look/presets.ts` `presetToCssVars` adds the prefix). The caret / selection / active-line /
 * error colours are not part of the look (fixed values there).
 */
export function lookToVars(look: Look): Record<string, string> {
  return {
    fg: look.fg,
    'font-size': `${look.fontSize}px`,
    'line-height': String(look.lineHeight),
    'line-bg': `rgb(${hexToRgb(look.lineBg)} / ${look.lineBgAlpha})`,
    'text-shadow': SHADOW_CSS[look.textShadow],
    'editor-opacity': String(look.opacity),
  };
}
