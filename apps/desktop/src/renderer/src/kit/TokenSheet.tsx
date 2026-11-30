/**
 * Gallery (UI05): the token sheet. Names come from the source of styles/vj-tokens.css (so a new
 * token appears here without touching this file); values are read from the live computed style, so
 * a token edit shows up without a restart (Vite HMR swaps the stylesheet; a MutationObserver on
 * <head> re-reads). Colours show their contrast against the panel and the control text.
 */
import { useEffect, useMemo, useState } from 'react';
import tokensCss from '../styles/vj-tokens.css?raw';

type Group = { id: string; title: string; match: (name: string, raw: string) => boolean };

const isColour = (raw: string) => /^(#[0-9a-f]{3,8}|rgba?\()/i.test(raw.trim());
const GROUPS: Group[] = [
  { id: 'colour', title: 'Colour', match: (_n, raw) => isColour(raw) },
  { id: 'size', title: 'Size', match: (n) => /^--vj-(size|border-w|ring-w|control-h)/.test(n) },
  { id: 'radius', title: 'Radius', match: (n) => n.startsWith('--vj-radius') },
  { id: 'space', title: 'Spacing', match: (n) => n.startsWith('--vj-space') },
  { id: 'type', title: 'Type scale', match: (n) => /^--vj-(type|text-size)/.test(n) },
  { id: 'shadow', title: 'Shadow / elevation', match: (n) => n.startsWith('--vj-shadow') },
  { id: 'motion', title: 'Motion', match: (n) => /^--vj-(motion|ease)/.test(n) },
];

/** `--vj-name: value;` pairs of the source, in file order (first definition wins). */
export function parseTokenNames(css: string): { name: string; raw: string }[] {
  const noComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const seen = new Set<string>();
  const out: { name: string; raw: string }[] = [];
  for (const m of noComments.matchAll(/(--vj-[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    if (seen.has(m[1]!)) continue;
    seen.add(m[1]!);
    out.push({ name: m[1]!, raw: m[2]!.trim() });
  }
  return out;
}

function rgbOf(v: string): [number, number, number] | null {
  const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
function luminance(c: [number, number, number]): number {
  const [r, g, b] = c.map((x) => {
    const v = x / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrastOf(a: [number, number, number], b: [number, number, number]): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** The computed value of a token, with var() / calc() resolved (a probe element per group kind). */
function computed(name: string, colour: boolean): string {
  const probe = document.createElement('span');
  probe.style.display = 'none';
  if (colour) probe.style.color = `var(${name})`;
  else probe.style.setProperty('--probe', `var(${name})`);
  document.body.appendChild(probe);
  const cs = getComputedStyle(probe);
  const v = colour ? cs.color : cs.getPropertyValue('--probe').trim();
  probe.remove();
  return v;
}

function useStyleVersion(): number {
  const [v, setV] = useState(0);
  useEffect(() => {
    const mo = new MutationObserver(() => setV((n) => n + 1));
    mo.observe(document.head, { childList: true, subtree: true, characterData: true });
    // presets / dev tools set tokens on <html style>
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
    return () => mo.disconnect();
  }, []);
  return v;
}

export function TokenSheet() {
  const names = useMemo(() => parseTokenNames(tokensCss), []);
  const version = useStyleVersion();
  const read = (name: string, colour: boolean) => {
    void version; // re-read after a stylesheet swap
    return computed(name, colour);
  };
  const panel = rgbOf(read('--vj-panel', true)) ?? [0, 0, 0];
  const text = rgbOf(read('--vj-control-fg', true)) ?? [255, 255, 255];
  return (
    <div data-testid="token-sheet">
      <h2 className="rr-gallery-section">Tokens (edit styles/vj-tokens.css; it updates live)</h2>
      {GROUPS.map((g) => {
        const items = names.filter(
          (n) => g.match(n.name, n.raw) && (g.id === 'colour' || !isColour(n.raw)),
        );
        return (
          <section key={g.id} aria-label={g.title} data-testid={`token-group-${g.id}`}>
            <h3>{g.title}</h3>
            <div className="rr-token-grid">
              {items.map(({ name }) => {
                const val = read(name, g.id === 'colour');
                const rgb = g.id === 'colour' ? rgbOf(val) : null;
                return (
                  <div className="rr-token" key={name} data-token={name}>
                    {g.id === 'colour' && (
                      // token-exempt: the swatch shows the token itself
                      <span className="rr-token-chip" style={{ background: `var(${name})` }} />
                    )}
                    {g.id === 'radius' && (
                      <span
                        className="rr-token-demo rr-token-chip"
                        style={{ borderRadius: `var(${name})` }}
                      />
                    )}
                    {g.id === 'space' && (
                      <span
                        className="rr-token-demo"
                        style={{ width: `var(${name})`, height: `var(--vj-size-control-sm)` }}
                      />
                    )}
                    {g.id === 'shadow' && (
                      <span className="rr-token-shadow" style={{ boxShadow: `var(${name})` }} />
                    )}
                    {g.id === 'size' && /control|icon|check/.test(name) && (
                      <span
                        className="rr-token-demo"
                        style={{ width: `var(${name})`, height: `var(${name})` }}
                      />
                    )}
                    {g.id === 'type' && name.includes('size') && (
                      <span style={{ fontSize: `var(${name})` }}>Aあ</span>
                    )}
                    {g.id === 'type' && name.includes('weight') && (
                      <span style={{ fontWeight: `var(${name})` }}>Aあ</span>
                    )}
                    <span style={{ minWidth: 0 }}>
                      <code className="rr-token-name">{name}</code>
                      <span className="rr-token-val">
                        {val}
                        {rgb &&
                          ` | ${contrastOf(rgb, panel as [number, number, number]).toFixed(1)}:1 vs panel | ${contrastOf(rgb, text as [number, number, number]).toFixed(1)}:1 vs control text`}
                      </span>
                    </span>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}
