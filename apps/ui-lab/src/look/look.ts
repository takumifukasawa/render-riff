/**
 * UL1d: the "Look" bar's model. A look is the type face, text size, button weight and control box
 * size of the next column, and (UL1e) its accent colour. K1: a look becomes a vernia-ui
 * theme (`lookToTheme`), written on <html> as the theme's `--vn-*` variables, plus three lab-only
 * `--lab-*` variables (optical centring, On style, popup corners); next/next.css maps them onto
 * the kit tokens inside `.lab-next`. The selection lives in the URL hash so a look can be
 * reloaded or shared. Lab-only: the faces other than Inter come from Google Fonts (index.html); the
 * app itself bundles its fonts (decision 0003).
 */

import { applyTheme, createTheme, themeToCssVars, type Theme } from 'vernia-ui';
import { ACCENTS, MUTED_CHROMA, accentHex, type AccentId } from './accent';
import { DEFAULT_TONE, TONES, toneOf, type ToneId } from './tone';

export type LookFont = 'inter' | 'intertight' | 'geist' | 'plex' | 'roboto' | 'system';

/** UL1g: how On / selected states and value bars are drawn. soft = today's (tab underline, round
 * switch, soft value bar with a value line); flat = Ableton-like filled rectangles (selected tab
 * filled with the accent, square switch, a stronger bar without the line) */
export type LookStyle = 'soft' | 'flat';
export const LOOK_STYLES: readonly { id: LookStyle; label: string }[] = [
  { id: 'soft', label: 'Soft (underline, round switch, value line)' },
  { id: 'flat', label: 'Flat (filled On, square, no value line)' },
];

/** the numeric fields of a look */
type NumericKey = 'size' | 'weight' | 'height' | 'pad' | 'radius';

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
  /** UL1g: panel / field / button greys */
  tone: ToneId;
  /** UL1g: On / value bar drawing */
  style: LookStyle;
};

/** UL1e: the shape plus the accent; a preset keeps the accent the user picked */
export type Look = LookShape & {
  accent: AccentId;
  /** same hue, lower chroma (any accent) */
  muted: boolean;
};

/** UL1g: a preset may also set the accent (the references' own selection colour) */
export type LookPreset = { name: string; look: LookShape; accent?: AccentId };

/** the JP fallback and OS faces after the chosen Latin face (same tail as --vj-font-ui) */
const FONT_TAIL =
  "'RenderRiffSansJP', 'Hiragino Sans', 'Hiragino Kaku Gothic ProN', 'Yu Gothic UI', 'Meiryo', sans-serif";

export const LOOK_FONTS: readonly { id: LookFont; label: string; stack: string }[] = [
  { id: 'inter', label: 'Inter (bundled)', stack: `'RenderRiffSans', ${FONT_TAIL}` },
  // UL1g: stand-in for Ableton Sans (not freely available): Inter's design with tighter spacing
  { id: 'intertight', label: 'Inter Tight', stack: `'Inter Tight', ${FONT_TAIL}` },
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
  height: [16, 18, 20, 22, 24],
  pad: [4, 6, 8, 10],
  radius: [0, 1, 2, 3, 4],
} as const satisfies Record<NumericKey, readonly number[]>;

/** the look the user picked on 2026-12-15, which the desktop app uses since DG6 (18 px controls,
 * Geist 11 px): the lab opens with it so its pages match the app (2026-12-21, user) */
export const DEFAULT_SHAPE: LookShape = {
  font: 'geist',
  size: 11,
  weight: 400,
  height: 18,
  pad: 8,
  radius: 3,
  tone: DEFAULT_TONE,
  style: 'soft',
};

/** the accent was Live orange until 2026-12-20, then vernia-ui's default (docs/design/render-riff.md) */
export const DEFAULT_LOOK: Look = { ...DEFAULT_SHAPE, accent: 'vernia', muted: false };

/** today's greys and On style: the UL1d / UL1f presets only set the face and box */
const NEXT = { tone: 'next', style: 'soft' } as const;

export const LOOK_PRESETS: readonly LookPreset[] = [
  // the look the user picked on 2026-12-15 (docs/plans/active/ui-design-research.md, decision log)
  { name: 'Chosen 2026-12-15', look: DEFAULT_SHAPE, accent: DEFAULT_LOOK.accent },
  // the lab's default until 2026-12-21 (bundled Inter 12 px, buttons 500, 24 px controls)
  {
    name: 'Earlier next (24 px)',
    look: { font: 'inter', size: 12, weight: 500, height: 24, pad: 8, radius: 4, ...NEXT },
  },
  {
    name: 'Tweeq',
    look: { font: 'system', size: 12, weight: 400, height: 24, pad: 9, radius: 4, ...NEXT },
  },
  {
    name: 'Blender-like',
    look: { font: 'inter', size: 11, weight: 400, height: 20, pad: 6, radius: 3, ...NEXT },
  },
  {
    name: 'Dense tool',
    look: { font: 'plex', size: 11, weight: 400, height: 20, pad: 6, radius: 2, ...NEXT },
  },
  {
    name: 'UE-like',
    look: { font: 'roboto', size: 11, weight: 400, height: 22, pad: 8, radius: 2, ...NEXT },
  },
  // UE x Blender mixes (user, 2026-12-15): Blender's Inter and tight padding with UE's height and
  // square corners, and UE's Roboto with Blender's 20 px rows.
  {
    name: 'UE x Blender (Inter 22)',
    look: { font: 'inter', size: 11, weight: 400, height: 22, pad: 6, radius: 2, ...NEXT },
  },
  {
    name: 'UE x Blender (Roboto 20)',
    look: { font: 'roboto', size: 11, weight: 400, height: 20, pad: 6, radius: 3, ...NEXT },
  },
  // UL1g (report UL1g has the reference table and sources). C4D draws its UI in the OS face
  // (Segoe UI on Windows) at 11, on mid greys with darker fields, small rounded boxes, blue selection.
  {
    name: 'C4D-like',
    look: {
      font: 'system',
      size: 11,
      weight: 400,
      height: 18,
      pad: 6,
      radius: 3,
      tone: 'c4d',
      style: 'soft',
    },
    accent: 'blue',
  },
  // Ableton Live: small square flat boxes, near-black fields, On = a filled orange rectangle.
  // Ableton Sans is not freely available: Inter Tight stands in.
  {
    name: 'Ableton-like',
    look: {
      font: 'intertight',
      size: 11,
      weight: 400,
      height: 16,
      pad: 4,
      radius: 0,
      tone: 'live',
      style: 'flat',
    },
    accent: 'orange',
  },
  // Ableton's flat, square, small look with Blender's Inter
  {
    name: 'Ableton x Blender',
    look: {
      font: 'inter',
      size: 11,
      weight: 400,
      height: 16,
      pad: 4,
      radius: 0,
      tone: 'live',
      style: 'flat',
    },
    accent: 'orange',
  },
];

const SHAPE_KEYS: readonly (keyof LookShape)[] = [
  'font',
  'size',
  'weight',
  'height',
  'pad',
  'radius',
  'tone',
  'style',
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
  tone: 'tone',
  style: 'style',
  accent: 'accent',
  muted: 'muted',
};

/** the preset whose shape matches; a preset that sets an accent (UL1g) also needs that accent */
export function findPreset(look: Look): LookPreset | undefined {
  return LOOK_PRESETS.find(
    (p) =>
      SHAPE_KEYS.every((k) => p.look[k] === look[k]) &&
      (p.accent === undefined || p.accent === look.accent),
  );
}

/** the look after picking a preset: its shape, and its accent when it has one (else the user's) */
export function applyPreset(look: Look, preset: LookPreset): Look {
  return { ...look, ...preset.look, ...(preset.accent ? { accent: preset.accent } : {}) };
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
  const tone = params.get(HASH_KEY.tone);
  if (TONES.some((t) => t.id === tone)) look.tone = tone as ToneId;
  const style = params.get(HASH_KEY.style);
  if (LOOK_STYLES.some((s) => s.id === style)) look.style = style as LookStyle;
  const num = (key: NumericKey, min: number, max: number): number | undefined => {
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
export const OPTICAL_Y: Record<LookFont, Record<number, number>> = {
  inter: { 11: 2, 12: 2 },
  intertight: { 11: 2, 12: 2 },
  geist: { 11: 2, 12: 1 },
  plex: { 11: 2, 12: 1 },
  roboto: { 11: 2, 12: 1 },
  system: { 11: 0, 12: 1 },
};

/** UL1g: never more than the room the tight line (1.2) leaves in the box: Inter 12 in a 16 px box
 * has 1 px (15 px line), and 2 px set the field text 1 px low; 1 px measured <= 0.5 for every face */
export function opticalY(look: LookShape): number {
  const room = look.height - Math.ceil(look.size * 1.2);
  return Math.min(OPTICAL_Y[look.font][look.size] ?? 2, Math.max(0, room));
}

/** The package theme of a look: its face, box sizes, greys and accent. */
export function lookToTheme(look: Look): Theme {
  const font = LOOK_FONTS.find((f) => f.id === look.font) ?? LOOK_FONTS[0]!;
  const tone = toneOf(look.tone);
  return createTheme({
    font: { family: font.stack, size: look.size, weight: look.weight },
    controlHeight: look.height,
    padding: look.pad,
    radius: look.radius,
    greys: {
      panel: tone.panel,
      input: tone.input,
      inputHover: tone.inputHover,
      control: tone.control,
      controlHover: tone.controlHover,
    },
    accent: accentHex(look.accent),
    accentChroma: look.muted ? MUTED_CHROMA : 1,
  });
}

/** the lab-only variables next to the theme's */
function labCssVars(look: Look): Record<string, string> {
  return {
    '--lab-optical-y': `${opticalY(look)}px`,
    // UL1g: 1 = flat On style (next.css mixes the On fills / switch radius / value line with it)
    '--lab-flat': look.style === 'flat' ? '1' : '0',
    // concentric popup (item radius + popup padding); square items get a square popup. A number,
    // not a var(): a var() written on <html> would resolve there, outside .lab-next's tokens
    '--lab-popup-concentric': look.radius === 0 ? '0' : '1',
  };
}

/** every variable a look writes: the theme's `--vn-*` and the lab's `--lab-*` */
export function lookCssVars(look: Look): Record<string, string> {
  return { ...themeToCssVars(lookToTheme(look)), ...labCssVars(look) };
}

/** writes the look on an element (<html> in the page): the package theme, then the lab variables */
export function applyLook(el: HTMLElement, look: Look): void {
  applyTheme(el, lookToTheme(look));
  for (const [k, v] of Object.entries(labCssVars(look))) el.style.setProperty(k, v);
}
