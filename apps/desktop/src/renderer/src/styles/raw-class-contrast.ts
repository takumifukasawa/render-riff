/**
 * Contrast of raw Tailwind palette classes (V03): decision 0013's 3:1 / 4.5:1 rule also holds where
 * the UI uses `text-red-400` or `border-amber-400` instead of a --vj token. Test helper (node only):
 * reads Tailwind's palette (oklch) from its theme.css and the class strings from the sources.
 */
export type Rgb = readonly [number, number, number]; // linear sRGB, 0..1

/** oklch(L% C h) -> linear sRGB (clamped; Björn Ottosson's OKLab matrices). */
export function oklchToLinear(l: number, c: number, hDeg: number): Rgb {
  const h = (hDeg * Math.PI) / 180;
  const a = c * Math.cos(h);
  const b = c * Math.sin(h);
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  return [
    clamp(4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_),
    clamp(-1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_),
    clamp(-0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_),
  ];
}

export function hexToLinear(hex: string): Rgb {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const lin = c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return [lin[0]!, lin[1]!, lin[2]!];
}

export function contrastLinear(x: Rgb, y: Rgb): number {
  const lum = (c: Rgb) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const [hi, lo] = [lum(x), lum(y)].sort((p, q) => q - p);
  return (hi! + 0.05) / (lo! + 0.05);
}

/** `--color-<name>-<shade>: oklch(...)` and `#hex` entries of Tailwind's theme.css. */
export function tailwindPalette(themeCss: string): Map<string, Rgb> {
  const out = new Map<string, Rgb>();
  const re =
    /--color-([a-z]+(?:-\d+)?):\s*(?:oklch\(([\d.]+)%\s+([\d.]+)\s+([\d.]+|none)\)|(#[0-9a-fA-F]{6}|#[0-9a-fA-F]{3}))\s*;/g;
  for (const m of themeCss.matchAll(re)) {
    if (m[5]) {
      const h = m[5].length === 4 ? `#${[...m[5].slice(1)].map((d) => d + d).join('')}` : m[5];
      out.set(m[1]!, hexToLinear(h));
    } else {
      const hue = m[4] === 'none' ? 0 : Number(m[4]);
      out.set(m[1]!, oklchToLinear(Number(m[2]) / 100, Number(m[3]), hue));
    }
  }
  return out;
}

const COLOR = '((?:[a-z]+-\\d{2,3})|white|black)';
const RAW_RE = new RegExp(
  `(?:^|\\s)(?:[a-z-]+:)*(text|border|bg)-${COLOR}(?:/(\\d+))?(?=\\s|$)`,
  'g',
);
const TOKEN_BG_RE = /(?:^|\s)bg-vj-([a-z-]+)(?=\s|$)/;

export type ClassUse = {
  file: string;
  line: number;
  kind: 'text' | 'border';
  color: string;
  /** The fill it is drawn on: a raw class / --vj token of the same class string, else the panel. */
  bg: { raw: string } | { token: string };
};

/**
 * Raw palette text / outline-border classes of every string literal in `source` that holds classes,
 * with the fill of the same string (or the panel: a fill set on a parent element is not seen) (state variants such as `hover:` / `disabled:` are skipped; a
 * translucent fill or a text alpha is skipped: no single colour to check).
 */
export function rawClassUses(file: string, source: string): ClassUse[] {
  const out: ClassUse[] = [];
  const strRe = /'([^'\n]*)'|"([^"\n]*)"|`([^`]*)`/g;
  for (const m of source.matchAll(strRe)) {
    const raw = m[1] ?? m[2] ?? m[3] ?? '';
    // A template's `${cond ? 'a' : 'b'}` parts: their quoted classes join the template's own.
    const inner = [...raw.matchAll(/\$\{[^}]*\}/g)].flatMap((x) =>
      [...x[0].matchAll(/'([^']*)'/g)].map((q) => q[1]!),
    );
    const text = `${raw.replace(/\$\{[^}]*\}/g, ' ')} ${inner.join(' ')}`;
    const line = source.slice(0, m.index).split('\n').length;
    const fills: string[] = [];
    const uses: { kind: 'text' | 'border'; color: string }[] = [];
    let alphaFill = false;
    for (const c of text.matchAll(RAW_RE)) {
      if (/(?:^|\s)[a-z-]+:/.test(c[0])) continue; // a state / breakpoint variant
      const [, kind, color, alpha] = c;
      if (kind === 'bg') {
        if (alpha) alphaFill = true;
        else fills.push(color!);
      } else if (!alpha) uses.push({ kind: kind as 'text' | 'border', color: color! });
    }
    // A border colour on a side-only border (`border-b`, a divider between rows) is decorative;
    // the 3:1 rule is for the outline of a control / chip (a full `border`).
    const outline = /(?:^|\s)border(?=\s|$)/.test(text);
    const checked = uses.filter((u) => u.kind === 'text' || outline);
    if (checked.length === 0 || alphaFill || fills.length > 1) continue;
    const token = TOKEN_BG_RE.exec(text)?.[1];
    const bg = fills[0] ? { raw: fills[0] } : { token: token ?? 'panel' };
    for (const u of checked) out.push({ file, line, ...u, bg });
  }
  return out;
}

/**
 * Class strings that draw a rounded box with a raw palette fill and no outline (`border`): a
 * control (button / select / chip) whose only edge is its fill (a `ring` counts as an outline). The test checks that fill against
 * the panel (0013: the boundary of a control >= 3:1).
 */
export function unoutlinedFills(
  file: string,
  source: string,
): { file: string; line: number; fill: string }[] {
  const out: { file: string; line: number; fill: string }[] = [];
  for (const m of source.matchAll(/'([^'\n]*)'|"([^"\n]*)"|`([^`]*)`/g)) {
    const text = (m[1] ?? m[2] ?? m[3] ?? '').replace(/\$\{[^}]*\}/g, ' ');
    if (!/(?:^|\s)rounded(?:-[a-z]+)?(?=\s|$)/.test(text)) continue;
    // A full border, or a ring (box-shadow: an outline that does not change the layout)
    if (/(?:^|\s)(?:border|ring|ring-1)(?=\s|$)/.test(text)) continue;
    const fill = /(?:^|\s)bg-([a-z]+-\d{2,3})(?=\s|$)/.exec(text)?.[1];
    if (!fill) continue;
    out.push({ file, line: source.slice(0, m.index).split('\n').length, fill });
  }
  return out;
}
