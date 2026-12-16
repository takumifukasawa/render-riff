/**
 * UL3a: the "Guidelines" page (#guidelines): heading-hierarchy options A / B / C side by side in
 * time (one at a time, switched in the hash) on an Inspector-like panel at 320 px and 240 px, and
 * a spec table of the six text levels read back from the option's CSS variables at runtime, so
 * the numbers are the drawn ones. Lab text, not product copy.
 */
import { useEffect, useRef, useState } from 'react';
import {
  HEADING_LEVELS,
  HEADING_OPTIONS,
  TEXT_STEPS,
  contrast,
  cssVarOf,
  hexOf,
  type HeadingLevelKey,
} from './heading-options';
import { InspectorMock } from './InspectorMock';
import type { HeadingOptionId } from './route';

type LevelSpec = {
  key: HeadingLevelKey;
  size: string;
  weight: string;
  color: string | null;
  tracking: string;
  textCase: string;
  h: string;
  above: string;
  below: string;
  band: string | null;
  line: string | null;
  rule: string | null;
  indent: string;
  rail: string;
};

const px = (s: string) => {
  const n = parseFloat(s);
  return Number.isFinite(n) ? `${Math.round(n * 100) / 100}` : s || '—';
};

/** resolves every level's variables on `panel` with a hidden probe (calc() / color-mix() become
 * px / rgb) */
export function readLevelSpecs(panel: HTMLElement): LevelSpec[] {
  const probe = document.createElement('span');
  probe.className = 'gl-probe';
  panel.append(probe);
  const cs = getComputedStyle(probe);
  const raw = getComputedStyle(panel);
  const length = (v: string) => {
    probe.style.width = `var(${v})`;
    return px(cs.width);
  };
  const color = (v: string) => {
    probe.style.color = `var(${v})`;
    return hexOf(cs.color);
  };
  const specs = HEADING_LEVELS.map(({ key }): LevelSpec => {
    const v = (p: Parameters<typeof cssVarOf>[1]) => cssVarOf(key, p);
    probe.style.fontWeight = `var(${v('weight')})`;
    return {
      key,
      size: length(v('size')),
      weight: cs.fontWeight,
      color: color(v('color')),
      tracking: raw.getPropertyValue(v('tracking')).trim() || '—',
      textCase: raw.getPropertyValue(v('case')).trim() || '—',
      h: length(v('h')),
      above: length(v('above')),
      below: length(v('below')),
      band: color(v('band')),
      line: color(v('line')),
      rule: color(v('rule')),
      indent: length(v('indent')),
      rail: length(v('rail')),
    };
  });
  probe.remove();
  return specs;
}

function Swatch({ hex }: { hex: string }) {
  return <span className="gl-swatch" style={{ background: hex }} />;
}

function ColourCell({ hex, bg }: { hex: string | null; bg: string | null }) {
  if (!hex) return <>—</>;
  const step = TEXT_STEPS.find((s) => s.hex === hex);
  return (
    <>
      <Swatch hex={hex} />
      {hex}
      <small>
        {step?.name ?? 'custom'}
        {bg ? ` · ${contrast(hex, bg).toFixed(2)}:1 on panel` : ''}
      </small>
    </>
  );
}

function separatorOf(s: LevelSpec) {
  const parts: string[] = [];
  if (s.band) parts.push(`band ${s.band}`);
  if (s.line) parts.push(`line ${s.line}`);
  if (s.rule) parts.push(`rule after title ${s.rule}`);
  if (s.indent !== '0') parts.push(`indent ${s.indent}`);
  if (s.rail !== '0') parts.push(`rail ${s.rail} px (section tint)`);
  return parts.length ? parts.join(' · ') : 'none (space only)';
}

function SpecTable({ specs, bg }: { specs: LevelSpec[]; bg: string | null }) {
  return (
    <table className="gl-spec" data-testid="gl-spec">
      <thead>
        <tr>
          <th>Level</th>
          <th>Size px</th>
          <th>Weight</th>
          <th>Colour</th>
          <th>Tracking / case</th>
          <th>Height px</th>
          <th>Above / below px</th>
          <th>Separator</th>
        </tr>
      </thead>
      <tbody>
        {specs.map((s) => {
          const level = HEADING_LEVELS.find((l) => l.key === s.key)!;
          return (
            <tr key={s.key} data-level={s.key}>
              <td>
                {level.name}
                <small>{level.where}</small>
              </td>
              <td>{s.size}</td>
              <td>{s.weight}</td>
              <td>
                <ColourCell hex={s.color} bg={bg} />
              </td>
              <td>
                {s.tracking} / {s.textCase}
              </td>
              <td>{s.h}</td>
              <td>
                {s.above} / {s.below}
                {s.key === 'label' && <small>above = gap between rows</small>}
              </td>
              <td>{separatorOf(s)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function GuidelinesPage(p: {
  opt: HeadingOptionId;
  onOpt: (opt: HeadingOptionId) => void;
  /** the look's hash: the table reads the variables again when it changes */
  lookKey: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [specs, setSpecs] = useState<LevelSpec[]>([]);
  const [bg, setBg] = useState<string | null>(null);
  useEffect(() => {
    // after the look's own effect has written the --lab-* variables on <html> (parent effects run
    // after this one), so read on the next frame
    const id = requestAnimationFrame(() => {
      const panel = host.current?.querySelector<HTMLElement>('.gl-panel');
      if (!panel) return;
      setSpecs(readLevelSpecs(panel));
      setBg(hexOf(getComputedStyle(panel).backgroundColor));
    });
    return () => cancelAnimationFrame(id);
  }, [p.opt, p.lookKey]);
  const option = HEADING_OPTIONS.find((o) => o.id === p.opt)!;
  return (
    <div className="gl-page" ref={host}>
      <div className="gl-switch" role="radiogroup" aria-label="Heading option">
        {HEADING_OPTIONS.map((o) => (
          <button
            key={o.id}
            type="button"
            role="radio"
            aria-checked={o.id === p.opt}
            onClick={() => p.onOpt(o.id)}
          >
            {o.name}
          </button>
        ))}
      </div>
      <p className="gl-note">{option.note}</p>
      <div className="gl-panels">
        {[320, 240].map((w) => (
          <div key={w} className="gl-panel-wrap">
            <span>{w} px</span>
            <InspectorMock opt={p.opt} width={w} />
          </div>
        ))}
      </div>
      <SpecTable specs={specs} bg={bg} />
    </div>
  );
}
