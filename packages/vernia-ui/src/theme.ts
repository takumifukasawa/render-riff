/**
 * The theme: one plain object of colours and sizes. `themeToCssVars` turns it into CSS custom
 * properties named `--vn-*` (the derived accent shades and status colours included); `applyTheme`
 * writes them on an element and marks it as a theme root (class `vn`), which the package's
 * stylesheets are scoped to.
 *
 * Derived colours:
 * - accent shades (`accentShades`), computed in OKLCH from the accent and measured against the
 *   value field's grey (`greys.input`): the fill with a text colour that reaches 4.5:1, a soft
 *   value bar (about 1.33:1 to the field), a stronger bar while dragging (about 1.7:1) and a value
 *   line (about 7.5:1). The bar and the line keep the accent's hue at a lower chroma;
 * - status colours (`statusAwayFrom`): an error / warning / success colour whose hue lies within
 *   30 degrees of the accent fill turns 35 degrees away from it, so a status never reads as the
 *   accent. The invalid ring uses the (turned) error colour.
 */
import { contrast, hueDistance, oklchOf, oklchToHex, type Oklch } from './color';

export type ThemeGreys = {
  /** pane background */
  panel: string;
  /** value field (text, number, select); the accent shades are measured against it */
  input: string;
  inputHover: string;
  /** button and switch track */
  control: string;
  controlHover: string;
  /** outlines and separators */
  border: string;
};

export type ThemeStatus = { error: string; warning: string; success: string };

/** text steps: normal, secondary, and inert (disabled values, icons) */
export type ThemeText = { primary: string; muted: string; inert: string };

export type ThemeFont = {
  /** a CSS font-family list */
  family: string;
  /** px */
  size: number;
  /** weight of buttons, chips and tabs */
  weight: number;
};

/** px: between related parts, between controls, between sections */
export type ThemeGaps = { related: number; control: number; section: number };

export type Theme = {
  greys: ThemeGreys;
  /** the accent colour (#rrggbb): selection, On, focus, value bars */
  accent: string;
  /** share of the accent's chroma used (1 = as given; 0.5 = a muted accent of the same hue) */
  accentChroma: number;
  status: ThemeStatus;
  text: ThemeText;
  font: ThemeFont;
  /** control height, px */
  controlHeight: number;
  /** horizontal padding of buttons and chips, px */
  padding: number;
  /** control corner radius, px */
  radius: number;
  /** focus ring width, px */
  ringWidth: number;
  gaps: ThemeGaps;
};

/** a theme with any part left out (nested groups may be partial too) */
export type ThemeInput = Partial<
  Omit<Theme, 'greys' | 'status' | 'text' | 'font' | 'gaps'> & {
    greys: Partial<ThemeGreys>;
    status: Partial<ThemeStatus>;
    text: Partial<ThemeText>;
    font: Partial<ThemeFont>;
    gaps: Partial<ThemeGaps>;
  }
>;

/** the library's name prefix: CSS variables are `--<prefix>-*`, classes `<prefix>` and
 * `<prefix>-*` (the stylesheets spell the same prefix) */
export const PREFIX = 'vn';
/** the class `applyTheme` puts on its element; the package's stylesheets are scoped to it */
export const THEME_CLASS = PREFIX;
/** the prefix of every CSS custom property the theme writes */
export const CSS_VAR_PREFIX = `--${PREFIX}-`;

export const DEFAULT_THEME: Theme = {
  greys: {
    panel: '#111113',
    input: '#212225',
    inputHover: '#272a2d',
    control: '#2e3135',
    controlHover: '#363a3f',
    border: '#3a3f45',
  },
  accent: '#8b7cf6',
  accentChroma: 1,
  status: { error: '#ff6369', warning: '#e5a50a', success: '#2ec27e' },
  text: { primary: '#edeef0', muted: '#b0b4ba', inert: '#777b84' },
  font: {
    family: "'Geist', system-ui, -apple-system, 'Segoe UI', sans-serif",
    size: 11,
    weight: 400,
  },
  controlHeight: 18,
  padding: 8,
  radius: 3,
  ringWidth: 1,
  gaps: { related: 6, control: 9, section: 18 },
};

/** A full theme: the defaults with `input` laid over them (nested groups merge key by key). */
export function createTheme(input: ThemeInput = {}): Theme {
  const d = DEFAULT_THEME;
  return {
    ...d,
    ...input,
    greys: { ...d.greys, ...input.greys },
    status: { ...d.status, ...input.status },
    text: { ...d.text, ...input.text },
    font: { ...d.font, ...input.font },
    gaps: { ...d.gaps, ...input.gaps },
  };
}

// ---------- accent shades ----------

/** dark and light text on the accent fill */
const ON_FILL_DARK = '#111113';
const ON_FILL_LIGHT = '#ffffff';
const FILL_TEXT_CONTRAST = 4.5;
const SOFT_CONTRAST = 1.33;
const SOFT_ACTIVE_CONTRAST = 1.7;
const LINE_CONTRAST = 7.5;
const SOFT_CHROMA = 0.5;
const LINE_CHROMA = 0.65;
/** under this chroma an accent counts as grey: its fill is used exactly as given */
const GREY_CHROMA = 0.02;
/** a status colour closer than this (degrees of hue) to a coloured accent turns away from it */
const STATUS_MIN_HUE_GAP = 30;
const STATUS_SHIFT = 35;
/** an accent fill with at most this chroma has no hue to keep away from */
const STATUS_ACCENT_MIN_CHROMA = 0.06;

export type AccentShades = {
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

const textOn = (fill: string) =>
  contrast(fill, ON_FILL_DARK) >= contrast(fill, ON_FILL_LIGHT) ? ON_FILL_DARK : ON_FILL_LIGHT;

/** the fill and its text colour: the text colour with more contrast; under 4.5:1 the fill's
 * lightness moves (darker under light text, lighter under dark text) until it reaches 4.5:1 */
function fillWithText(base: Oklch): { fill: string; fillFg: string } {
  const start = oklchToHex(base);
  const fg = textOn(start);
  let o = base;
  let fill = start;
  for (let i = 0; i < 60 && contrast(fill, fg) < FILL_TEXT_CONTRAST; i++) {
    o = { ...o, l: o.l + (fg === ON_FILL_DARK ? 0.005 : -0.005) };
    fill = oklchToHex(o);
  }
  return { fill, fillFg: fg };
}

/**
 * The shades of an accent measured against the value field `field`. `chroma` scales the accent's
 * chroma (1 = as given). A grey accent keeps its exact colour as the fill.
 */
export function accentShades(accent: string, field: string, chroma = 1): AccentShades {
  const o = oklchOf(accent);
  const { fill, fillFg } =
    o.c < GREY_CHROMA
      ? { fill: accent.toLowerCase(), fillFg: textOn(accent) }
      : fillWithText({ ...o, c: o.c * chroma });
  const f = oklchOf(fill);
  return {
    fill,
    fillFg,
    soft: shadeAt(f.h, f.c * SOFT_CHROMA, SOFT_CONTRAST, field),
    softActive: shadeAt(f.h, f.c * SOFT_CHROMA, SOFT_ACTIVE_CONTRAST, field),
    line: shadeAt(f.h, f.c * LINE_CHROMA, LINE_CONTRAST, field),
  };
}

/**
 * A status colour next to an accent fill. When the fill has a hue (chroma > 0.06) within 30
 * degrees of the status colour's hue, the status colour turns 35 degrees away from the fill's hue
 * at the same lightness and chroma; otherwise it is returned as given.
 */
export function statusAwayFrom(status: string, accentFill: string): string {
  const a = oklchOf(accentFill);
  const s = oklchOf(status);
  if (a.c <= STATUS_ACCENT_MIN_CHROMA || hueDistance(a.h, s.h) >= STATUS_MIN_HUE_GAP) return status;
  const signed = ((s.h - a.h + 540) % 360) - 180;
  const dir = signed >= 0 ? 1 : -1;
  return oklchToHex({ ...s, h: (a.h + dir * STATUS_SHIFT + 360) % 360 });
}

/** The colours the theme derives: the accent shades and the status colours next to the accent. */
export type ThemeColors = {
  accent: AccentShades;
  error: string;
  warning: string;
  success: string;
  /** the ring of a field whose value is invalid */
  invalid: string;
};

export function themeColors(theme: Theme): ThemeColors {
  const accent = accentShades(theme.accent, theme.greys.input, theme.accentChroma);
  const error = statusAwayFrom(theme.status.error, accent.fill);
  return {
    accent,
    error,
    warning: statusAwayFrom(theme.status.warning, accent.fill),
    success: statusAwayFrom(theme.status.success, accent.fill),
    invalid: error,
  };
}

// ---------- CSS variables ----------

const px = (n: number) => `${n}px`;

/** The theme as `--vn-*` custom properties. */
export function themeToCssVars(theme: Theme): Record<string, string> {
  const c = themeColors(theme);
  const g = theme.greys;
  const v: Record<string, string> = {
    font: theme.font.family,
    'font-size': px(theme.font.size),
    'font-weight': String(theme.font.weight),
    'control-height': px(theme.controlHeight),
    padding: px(theme.padding),
    radius: px(theme.radius),
    'ring-width': px(theme.ringWidth),
    'gap-related': px(theme.gaps.related),
    'gap-control': px(theme.gaps.control),
    'gap-section': px(theme.gaps.section),
    panel: g.panel,
    input: g.input,
    'input-hover': g.inputHover,
    control: g.control,
    'control-hover': g.controlHover,
    border: g.border,
    text: theme.text.primary,
    'text-muted': theme.text.muted,
    'text-inert': theme.text.inert,
    accent: c.accent.fill,
    'accent-fg': c.accent.fillFg,
    'accent-soft': c.accent.soft,
    'accent-soft-active': c.accent.softActive,
    'accent-line': c.accent.line,
    focus: c.accent.fill,
    error: c.error,
    warning: c.warning,
    success: c.success,
    invalid: c.invalid,
  };
  return Object.fromEntries(Object.entries(v).map(([k, val]) => [`${CSS_VAR_PREFIX}${k}`, val]));
}

/** The element's style API this module writes through (an HTMLElement in a page). */
export type ThemeTarget = {
  style: Pick<CSSStyleDeclaration, 'setProperty'>;
  classList: Pick<DOMTokenList, 'add'>;
};

/** Writes the theme's variables on `el` (`document.documentElement` for a whole page) and marks
 * it as a theme root. */
export function applyTheme(el: ThemeTarget, theme: Theme): void {
  for (const [k, val] of Object.entries(themeToCssVars(theme))) el.style.setProperty(k, val);
  el.classList.add(THEME_CLASS);
}
