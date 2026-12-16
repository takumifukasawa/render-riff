/**
 * UL3a: the heading-hierarchy options of the design guideline draft and the levels each one
 * defines. The values themselves live only in guidelines/headings.css (one class per option); the
 * spec table reads them back from the CSS variables, so this file holds names and the variable
 * names, never a size or a colour.
 */
import type { HeadingOptionId } from './route';

export type HeadingOption = {
  id: HeadingOptionId;
  /** short name on the switch */
  name: string;
  /** what the option tries, one line (lab text, not product copy) */
  note: string;
};

export const HEADING_OPTIONS: readonly HeadingOption[] = [
  {
    id: 'a',
    name: 'A  Size-flat',
    note: 'Every level at the UI size; sections differ by weight, the brightest text and a raised band; groups by weight, a dim grey and a hairline above. Dense rows (Blender).',
  },
  {
    id: 'b',
    name: 'B  Small caps',
    note: 'Sections one pixel smaller, upper case with tracking in a dim grey, no band, room above instead of a line; groups at the UI size, medium weight. Airy rows (UE / Ableton).',
  },
  {
    id: 'c',
    name: 'C  Indent + rail',
    note: "Sections one pixel larger and bold; their content is indented behind a thin rail in the section's tint; groups are indented headers followed by a hairline (C4D / After Effects).",
  },
];

/** the six text levels; `key` is the middle part of the CSS variables (--gl-<key>-<prop>) */
export const HEADING_LEVELS = [
  { key: 'panel', name: '1 Panel header', where: 'dock tab / panel title and its actions' },
  { key: 'section', name: '2 Section header', where: 'collapsible: chevron, enable, ⋯ / reset' },
  { key: 'group', name: '3 Group header', where: 'sub-heading inside a section' },
  { key: 'label', name: '4 Row label', where: 'label column of a row' },
  { key: 'value', name: '5 Value', where: 'text inside the inputs' },
  { key: 'meta', name: '6 Meta', where: 'units, counts, numeric hints' },
] as const;

export type HeadingLevelKey = (typeof HEADING_LEVELS)[number]['key'];

/** the properties every level defines (headings.css declares each of them for each level) */
export const HEADING_PROPS = [
  'size',
  'weight',
  'color',
  'tracking',
  'case',
  'h',
  'above',
  'below',
  'band',
  'line',
  'rule',
  'indent',
  'rail',
] as const;

export type HeadingProp = (typeof HEADING_PROPS)[number];

export const cssVarOf = (level: HeadingLevelKey, prop: HeadingProp) => `--gl-${level}-${prop}`;

/** the text greys of the next look (Radix slate dark, research doc 1-3) by name, for the table */
export const TEXT_STEPS: readonly { hex: string; name: string }[] = [
  { hex: '#edeef0', name: 'step 12 (text)' },
  { hex: '#b0b4ba', name: 'step 11 (label)' },
  { hex: '#8e9299', name: 'between 10 and 11' },
  { hex: '#777b84', name: 'step 10 (subtle)' },
];

/** '#rrggbb' from a computed colour ('rgb(…)', 'rgba(…)', 'color(srgb …)' or a hex); null when it
 * cannot be read or is fully transparent */
export function hexOf(css: string): string | null {
  const s = css.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  const to2 = (x: number) =>
    Math.round(Math.min(255, Math.max(0, x)))
      .toString(16)
      .padStart(2, '0');
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(
    s,
  );
  if (rgb) {
    const a = rgb[4] === undefined ? 1 : alphaOf(rgb[4]);
    if (a === 0) return null;
    return `#${to2(+rgb[1]!)}${to2(+rgb[2]!)}${to2(+rgb[3]!)}`;
  }
  const srgb = /^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/.exec(s);
  if (srgb) {
    const a = srgb[4] === undefined ? 1 : alphaOf(srgb[4]);
    if (a === 0) return null;
    return `#${to2(+srgb[1]! * 255)}${to2(+srgb[2]! * 255)}${to2(+srgb[3]! * 255)}`;
  }
  return null;
}

const alphaOf = (a: string) => (a.endsWith('%') ? parseFloat(a) / 100 : parseFloat(a));

/** WCAG contrast ratio of two '#rrggbb' colours */
export function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const [r, g, bl] = c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}
