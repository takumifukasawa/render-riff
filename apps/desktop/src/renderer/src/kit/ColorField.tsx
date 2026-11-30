/**
 * ColorField (UI06): a colour as `#rrggbb` text with a swatch. No native colour input (decision
 * 0017): the hex is typed, Enter / blur commits when it is a valid 6-digit hex (3 digits expand),
 * Escape or junk reverts. The swatch shows the committed colour (its fill is the value, data).
 */
import { useState } from 'react';
import { TextField } from './TextField';

/** `#rgb` / `#rrggbb` (with or without `#`) as lower-case `#rrggbb`; anything else = null. */
export function parseHexColor(text: string): string | null {
  const m = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(text.trim());
  if (!m) return null;
  const h = m[1]!.toLowerCase();
  return `#${h.length === 3 ? [...h].map((c) => c + c).join('') : h}`;
}

export type ColorFieldProps = {
  value: string;
  onChange: (hex: string) => void;
  /** Accessible name of the text field. */
  label: string;
  testId?: string;
  disabled?: boolean;
};

export function ColorField(p: ColorFieldProps) {
  const [typed, setTyped] = useState<{ text: string; base: string } | null>(null);
  const draft = typed && typed.base === p.value ? typed.text : null;
  const commit = () => {
    if (draft !== null) {
      const hex = parseHexColor(draft);
      if (hex !== null && hex !== p.value) p.onChange(hex);
    }
    setTyped(null);
  };
  return (
    <span className="rr-row">
      <span
        className="rr-swatch"
        aria-hidden="true"
        data-testid={p.testId ? `${p.testId}-swatch` : undefined}
        style={{ background: p.value }}
      />
      <TextField
        aria-label={p.label}
        disabled={p.disabled}
        data-testid={p.testId}
        value={draft ?? p.value}
        invalid={draft !== null && parseHexColor(draft) === null}
        style={{ width: '7em' }}
        onChange={(e) => setTyped({ text: e.target.value, base: p.value })}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
          else if (e.key === 'Escape') setTyped(null);
        }}
      />
    </span>
  );
}
