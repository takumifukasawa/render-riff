/**
 * UL1d: the "Look" bar's model. A look is the type face, text size, button weight and control box
 * size of the next column, and (UL1e) its accent colour; it becomes `--lab-*` CSS variables on <html>, which next/next.css maps
 * onto the kit tokens inside `.lab-next`. The selection lives in the URL hash so a look can be
 * reloaded or shared. Lab-only: the faces other than Inter come from Google Fonts (index.html); the
 * app itself bundles its fonts (decision 0003).
 */

import { ACCENTS, DEFAULT_ACCENT, accentCssVars, type AccentId } from './accent';

export type LookFont = 'inter' | 'geist' | 'plex' | 'roboto' | 'system';

/** the face and box of the next look (what a preset sets) */
export type LookShape = {
  font: LookFont;
  /** UI text size, px */
  size: number;
  /** weight of buttons, chips and tabs */
  weight: number;
  /** control height, px */
  height: number;
  /** horizontal padding of buttons and chips, px */
  pad: number;
  /** control corner radius, px */
  radius: number;
};

/** UL1e: the shape plus the accent; a preset keeps the accent the user picked */
export type Look = LookShape & {
  accent: AccentId;
  /** same hue, lower chroma (any accent) */
  muted: boolean;
};

export type LookPreset = { name: string; look: LookShape };

/** the JP fallback and OS faces after the chosen Latin face (same tail as --vj-font-ui) */
const FONT_TAIL =
  "'RenderRiffSansJP', 'Hiragino Sans', 'Hiragino Kaku Gothic ProN', 'Yu Gothic UI', 'Meiryo', sans-serif";

export const LOOK_FONTS: readonly { id: LookFont; label: string; stack: string }[] = [
  { id: 'inter', label: 'Inter (bundled)', stack: `'RenderRiffSans', ${FONT_TAIL}` },
  { id: 'geist', label: 'Geist', stack: `'Geist', ${FONT_TAIL}` },
  { id: 'plex', label: 'IBM Plex Sans', stack: `'IBM Plex Sans', ${FONT_TAIL}` },
  { id: 'roboto', label: 'Roboto', stack: `'Roboto', ${FONT_TAIL}` },
  {
    id: 'system',
    label: 'system-ui',
    stack: `system-ui, -apple-system, 'Segoe UI', ${FONT_TAIL}`,
  },
];

export const LOOK_OPTIONS = {
  size: [11, 12],
  weight: [400, 500],
  height: [20, 22, 24],
  pad: [6, 8, 10],
  radius: [2, 3, 4],
} as const satisfies Record<Exclude<keyof LookShape, 'font'>, readonly number[]>;

export const DEFAULT_SHAPE: LookShape = {
  font: 'inter',
  size: 12,
  weight: 500,
  height: 24,
  pad: 8,
  radius: 4,
};

export const DEFAULT_LOOK: Look = { ...DEFAULT_SHAPE, accent: DEFAULT_ACCENT, muted: false };

export const LOOK_PRESETS: readonly LookPreset[] = [
  { name: 'Current next', look: DEFAULT_SHAPE },
  { name: 'Tweeq', look: { font: 'system', size: 12, weight: 400, height: 24, pad: 9, radius: 4 } },
  {
    name: 'Blender-like',
    look: { font: 'inter', size: 11, weight: 400, height: 20, pad: 6, radius: 3 },
  },
  {
    name: 'Dense tool',
    look: { font: 'plex', size: 11, weight: 400, height: 20, pad: 6, radius: 2 },
  },
  {
    name: 'UE-like',
    look: { font: 'roboto', size: 11, weight: 400, height: 22, pad: 8, radius: 2 },
  },
  // UE x Blender mixes (user, 2026-12-15): Blender's Inter and tight padding with UE's height and
  // square corners, and UE's Roboto with Blender's 20 px rows.
  {
    name: 'UE x Blender (Inter 22)',
    look: { font: 'inter', size: 11, weight: 400, height: 22, pad: 6, radius: 2 },
  },
  {
    name: 'UE x Blender (Roboto 20)',
    look: { font: 'roboto', size: 11, weight: 400, height: 20, pad: 6, radius: 3 },
  },
];

const SHAPE_KEYS: readonly (keyof LookShape)[] = [
  'font',
  'size',
  'weight',
  'height',
  'pad',
  'radius',
];
const LOOK_KEYS: readonly (keyof Look)[] = [...SHAPE_KEYS, 'accent', 'muted'];
/** hash key per field (h for height keeps the hash short) */
const HASH_KEY: Record<keyof Look, string> = {
  font: 'font',
  size: 'size',
  weight: 'weight',
  height: 'h',
  pad: 'pad',
  radius: 'radius',
  accent: 'accent',
  muted: 'muted',
};

/** the preset whose shape matches (the accent is not part of a preset) */
export function findPreset(look: LookShape): LookPreset | undefined {
  return LOOK_PRESETS.find((p) => SHAPE_KEYS.every((k) => p.look[k] === look[k]));
}

export function lookToHash(look: Look): string {
  return `#${LOOK_KEYS.map((k) => {
    const v = look[k];
    return `${HASH_KEY[k]}=${typeof v === 'boolean' ? Number(v) : v}`;
  }).join('&')}`;
}

/** reads a look from a URL hash; a missing or unknown value keeps the default (whole numbers in
 * 8..40 px are accepted for the numeric fields, so a preset's off-list value such as pad 9 survives) */
export function lookFromHash(hash: string): Look {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const look: Look = { ...DEFAULT_LOOK };
  const font = params.get(HASH_KEY.font);
  if (LOOK_FONTS.some((f) => f.id === font)) look.font = font as LookFont;
  const accent = params.get(HASH_KEY.accent);
  if (ACCENTS.some((a) => a.id === accent)) look.accent = accent as AccentId;
  look.muted = params.get(HASH_KEY.muted) === '1';
  const num = (
    key: Exclude<keyof LookShape, 'font'>,
    min: number,
    max: number,
  ): number | undefined => {
    const raw = params.get(HASH_KEY[key]);
    if (raw === null || !/^\d+$/.test(raw)) return undefined;
    const n = Number(raw);
    return n >= min && n <= max ? n : undefined;
  };
  look.size = num('size', 9, 16) ?? look.size;
  look.weight = num('weight', 100, 900) ?? look.weight;
  look.height = num('height', 16, 40) ?? look.height;
  look.pad = num('pad', 0, 24) ?? look.pad;
  look.radius = num('radius', 0, 12) ?? look.radius;
  return look;
}

/**
 * Optical vertical centring (UL1c `--lab-optical-y`): one top padding that moves the centred text
 * down by half of it. The cap-height centre of every face here sits within a fraction of a pixel of
 * the line centre, so what is left is how the baseline rounds; that depends on the face and the
 * text size, not on the control height. Values picked from headless measurements of every
 * face x size x height (report UL1d): each keeps |offset| <= 0.5 px in buttons, fields, selects,
 * menus and tabs; Inter 12 keeps UL1c's half pixel below.
 */
const OPTICAL_Y: Record<LookFont, Record<number, number>> = {
  inter: { 11: 2, 12: 2 },
  geist: { 11: 2, 12: 1 },
  plex: { 11: 2, 12: 1 },
  roboto: { 11: 2, 12: 1 },
  system: { 11: 0, 12: 1 },
};

export function opticalY(look: LookShape): number {
  return OPTICAL_Y[look.font][look.size] ?? 2;
}

export function lookCssVars(look: Look): Record<string, string> {
  const font = LOOK_FONTS.find((f) => f.id === look.font) ?? LOOK_FONTS[0]!;
  return {
    '--lab-font': font.stack,
    '--lab-font-size': `${look.size}px`,
    '--lab-weight': String(look.weight),
    '--lab-h': `${look.height}px`,
    '--lab-pad': `${look.pad}px`,
    '--lab-radius': `${look.radius}px`,
    '--lab-optical-y': `${opticalY(look)}px`,
    ...accentCssVars(look.accent, look.muted),
  };
}

/** writes the variables on an element (<html> in the page) */
export function applyLook(el: HTMLElement, look: Look): void {
  for (const [k, v] of Object.entries(lookCssVars(look))) el.style.setProperty(k, v);
}
