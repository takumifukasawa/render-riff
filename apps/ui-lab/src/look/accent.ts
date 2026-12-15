/**
 * UL1e: the accent of the next look, switchable in the Look bar. Every place that uses the accent
 * (On / selected / primary fill, menu hover, focus ring, value bar, value line, drag ticks and the
 * speed gauge) reads the `--lab-accent-*` variables written from here, so one preset recolours all
 * of them. The softer shades are computed per accent in OKLCH (same hue, lower chroma) so they keep
 * the contrast roles of today's blue against the field (#212225):
 * - bar ≈ 1.33:1, dragging bar ≈ 1.7:1 (today #0d3a66 1.37, #0f4a85 1.77);
 * - value line ≈ 7.5:1 (today #70b8ff 7.6);
 * - text on the fill: dark or white, whichever reaches 4.5:1; when neither does (Koma rose is 4.3
 *   with both) the fill's lightness moves just far enough.
 * Status colours (error / warning / ok, record red) are not the accent; when the accent's hue is
 * within 30° of a status colour, that status colour turns 35° away from the accent (see statusTone).
 */

export type AccentId = 'blue' | 'rose' | 'amber' | 'teal' | 'violet' | 'mono' | 'orange';

export const ACCENTS: readonly { id: AccentId; label: string; hex: string }[] = [
  { id: 'blue', label: 'Blue (current)', hex: '#0090ff' },
  { id: 'rose', label: 'Koma rose', hex: '#c85168' },
  { id: 'amber', label: 'Amber', hex: '#f5a524' },
  { id: 'teal', label: 'Teal', hex: '#12a594' },
  { id: 'violet', label: 'Violet', hex: '#8e4ec6' },
  { id: 'mono', label: 'Mono (no hue)', hex: '#d4d4d8' },
  // UL1g: the orange of Ableton Live's On / selected states (estimate, report UL1g; 未確認)
  { id: 'orange', label: 'Live orange', hex: '#ff9a2e' },
];

export const DEFAULT_ACCENT: AccentId = 'blue';

/** the value field's fill the shades are measured against (UL1g: a look's greys may pass another) */
export const FIELD_BG = '#212225';
const TEXT_DARK = '#111113';
const TEXT_LIGHT = '#ffffff';
export const STATUS = { error: '#ff6369', warn: '#e5a50a', ok: '#2ec27e' } as const;

const SOFT_CONTRAST = 1.33;
const SOFT_ACTIVE_CONTRAST = 1.7;
const LINE_CONTRAST = 7.5;
const SOFT_CHROMA = 0.5;
const LINE_CHROMA = 0.65;
/** muted: same hue and lightness, this share of the chroma */
const MUTED_CHROMA = 0.5;
const STATUS_MIN_HUE_GAP = 30;
const STATUS_SHIFT = 35;

// ---------- colour math (sRGB <-> OKLab / OKLCH, WCAG contrast) ----------

type Rgb = [number, number, number];
export type Oklch = { l: number; c: number; h: number };

const toLinear = (u: number) => (u <= 0.04045 ? u / 12.92 : ((u + 0.055) / 1.055) ** 2.4);
const fromLinear = (u: number) => (u <= 0.0031308 ? 12.92 * u : 1.055 * u ** (1 / 2.4) - 0.055);

function hexToRgb(hex: string): Rgb {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function rgbToHex(rgb: Rgb): string {
  return `#${rgb
    .map((u) =>
      Math.round(Math.min(1, Math.max(0, u)) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map(toLinear) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

export function oklchOf(hex: string): Oklch {
  const [r, g, b] = hexToRgb(hex).map(toLinear) as Rgb;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const h = (Math.atan2(B, A) * 180) / Math.PI;
  return { l: L, c: Math.hypot(A, B), h: h < 0 ? h + 360 : h };
}

function oklchToRgb({ l: L, c, h }: Oklch): Rgb {
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    fromLinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    fromLinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    fromLinear(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

/** the colour as hex; out of the sRGB gamut the chroma is lowered until it fits (hue kept) */
export function oklchToHex(o: Oklch): string {
  let c = o.c;
  for (let i = 0; i < 40; i++) {
    const rgb = oklchToRgb({ ...o, c });
    if (rgb.every((u) => u >= -0.001 && u <= 1.001)) return rgbToHex(rgb);
    c *= 0.93;
  }
  return rgbToHex(oklchToRgb({ ...o, c: 0 }));
}

export const hueDistance = (a: number, b: number): number => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

/** the lightness (above the field) at which the hue / chroma reaches `target` contrast to the field */
function shadeAt(h: number, c: number, target: number, field: string): string {
  let lo = oklchOf(field).l;
  let hi = 1;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (contrast(oklchToHex({ l: mid, c, h }), field) < target) lo = mid;
    else hi = mid;
  }
  return oklchToHex({ l: hi, c, h });
}

// ---------- tokens ----------

export type AccentTokens = {
  /** On / selected / primary fill, menu hover, focus ring */
  fill: string;
  /** text and icons on the fill */
  fillFg: string;
  /** value bar */
  soft: string;
  /** value bar while dragging */
  softActive: string;
  /** value line, drag ticks, speed gauge marker */
  line: string;
};

const baseOf = (id: AccentId, muted: boolean): Oklch => {
  const hex = (ACCENTS.find((a) => a.id === id) ?? ACCENTS[0]!).hex;
  const o = oklchOf(hex);
  return muted ? { ...o, c: o.c * MUTED_CHROMA } : o;
};

/** the fill and its text colour: the text colour with more contrast; under 4.5:1 the fill moves
 * (darker under white text, lighter under dark text) until it reaches 4.5:1 */
function fillWithText(base: Oklch): { fill: string; fillFg: string } {
  const start = oklchToHex(base);
  const fg = contrast(start, TEXT_DARK) >= contrast(start, TEXT_LIGHT) ? TEXT_DARK : TEXT_LIGHT;
  let o = base;
  let fill = start;
  for (let i = 0; i < 60 && contrast(fill, fg) < 4.5; i++) {
    o = { ...o, l: o.l + (fg === TEXT_DARK ? 0.005 : -0.005) };
    fill = oklchToHex(o);
  }
  return { fill, fillFg: fg };
}

export function accentTokens(id: AccentId, muted: boolean, field: string = FIELD_BG): AccentTokens {
  const base = baseOf(id, muted);
  // mono's fill is the exact grey asked for; muting a grey changes nothing
  const { fill, fillFg } =
    id === 'mono' ? { fill: '#d4d4d8', fillFg: TEXT_DARK } : fillWithText(base);
  const o = oklchOf(fill);
  return {
    fill,
    fillFg,
    soft: shadeAt(o.h, o.c * SOFT_CHROMA, SOFT_CONTRAST, field),
    softActive: shadeAt(o.h, o.c * SOFT_CHROMA, SOFT_ACTIVE_CONTRAST, field),
    line: shadeAt(o.h, o.c * LINE_CHROMA, LINE_CONTRAST, field),
  };
}

/**
 * A status colour next to this accent. When the accent has a hue (chroma > 0.06) within 30° of the
 * status colour's hue, the status colour turns 35° away from the accent's hue at the same lightness
 * and chroma (error next to Koma rose becomes an orange red, warning next to amber a yellow), so an
 * error pill never reads as an accent-filled chip.
 */
export function statusTone(hex: string, id: AccentId, muted: boolean): string {
  const a = oklchOf(accentTokens(id, muted).fill);
  const s = oklchOf(hex);
  if (a.c <= 0.06 || hueDistance(a.h, s.h) >= STATUS_MIN_HUE_GAP) return hex;
  const signed = ((s.h - a.h + 540) % 360) - 180;
  const dir = signed >= 0 ? 1 : -1;
  return oklchToHex({ ...s, h: (a.h + dir * STATUS_SHIFT + 360) % 360 });
}

export const errorTone = (id: AccentId, muted: boolean) => statusTone(STATUS.error, id, muted);

export function accentCssVars(
  id: AccentId,
  muted: boolean,
  field: string = FIELD_BG,
): Record<string, string> {
  const t = accentTokens(id, muted, field);
  return {
    '--lab-accent': t.fill,
    '--lab-accent-fg': t.fillFg,
    '--lab-accent-soft': t.soft,
    '--lab-accent-soft-active': t.softActive,
    '--lab-accent-line': t.line,
    '--lab-status-error': errorTone(id, muted),
    '--lab-status-warn': statusTone(STATUS.warn, id, muted),
    '--lab-status-ok': statusTone(STATUS.ok, id, muted),
  };
}
