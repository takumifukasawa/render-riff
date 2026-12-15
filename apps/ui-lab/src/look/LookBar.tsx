/**
 * UL1d: the fixed "Look" bar at the top of the lab. It switches the next column's face, text size,
 * button weight, control box and (UL1e) accent colour (--lab-* variables on <html>, see look.ts) and keeps the choice in
 * the URL hash. Lab tool, not product UI: plain native controls with words.
 */
import { useEffect, useState } from 'react';
import { ACCENTS, type AccentId } from './accent';
import {
  LOOK_FONTS,
  LOOK_OPTIONS,
  LOOK_PRESETS,
  applyLook,
  findPreset,
  lookFromHash,
  lookToHash,
  type Look,
  type LookFont,
} from './look';

/** the look in the URL hash, applied to <html> on every change */
export function useLook(): [Look, (look: Look) => void] {
  const [look, setLookState] = useState<Look>(() => lookFromHash(window.location.hash));
  useEffect(() => {
    applyLook(document.documentElement, look);
    const hash = lookToHash(look);
    if (window.location.hash !== hash) window.history.replaceState(null, '', hash);
  }, [look]);
  useEffect(() => {
    // a hand-edited or pasted hash
    const onHash = () => {
      if (/(^|[#&])(font|accent)=/.test(window.location.hash))
        setLookState(lookFromHash(window.location.hash));
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  return [look, setLookState];
}

const NUMERIC: readonly { key: keyof typeof LOOK_OPTIONS; label: string; unit: string }[] = [
  { key: 'size', label: 'Size', unit: 'px' },
  { key: 'weight', label: 'Button weight', unit: '' },
  { key: 'height', label: 'Height', unit: 'px' },
  { key: 'pad', label: 'Padding', unit: 'px' },
  { key: 'radius', label: 'Radius', unit: 'px' },
];

export function LookBar({ look, onChange }: { look: Look; onChange: (look: Look) => void }) {
  const preset = findPreset(look);
  return (
    <div className="lab-lookbar" role="toolbar" aria-label="Look">
      <strong>Look</strong>
      <label>
        Preset
        <select
          value={preset?.name ?? ''}
          onChange={(e) => {
            const p = LOOK_PRESETS.find((x) => x.name === e.target.value);
            // a preset sets the shape; the accent stays
            if (p) onChange({ ...look, ...p.look });
          }}
        >
          {preset ? null : <option value="">Custom</option>}
          {LOOK_PRESETS.map((p) => (
            <option key={p.name} value={p.name}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Font
        <select
          value={look.font}
          onChange={(e) => onChange({ ...look, font: e.target.value as LookFont })}
        >
          {LOOK_FONTS.map((f) => (
            <option key={f.id} value={f.id}>
              {f.label}
            </option>
          ))}
        </select>
      </label>
      {NUMERIC.map(({ key, label, unit }) => {
        const values: readonly number[] = LOOK_OPTIONS[key];
        // a preset may use an off-list value (Tweeq's 9 px padding): show it too
        const options = values.includes(look[key])
          ? values
          : [...values, look[key]].sort((a, b) => a - b);
        return (
          <label key={key}>
            {label}
            <select
              value={look[key]}
              onChange={(e) => onChange({ ...look, [key]: Number(e.target.value) })}
            >
              {options.map((v) => (
                <option key={v} value={v}>
                  {v}
                  {unit}
                </option>
              ))}
            </select>
          </label>
        );
      })}
      <label>
        Accent
        <select
          value={look.accent}
          onChange={(e) => onChange({ ...look, accent: e.target.value as AccentId })}
        >
          {ACCENTS.map((a) => (
            <option key={a.id} value={a.id}>
              {a.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        <input
          type="checkbox"
          checked={look.muted}
          onChange={(e) => onChange({ ...look, muted: e.target.checked })}
        />
        Muted
      </label>
    </div>
  );
}
