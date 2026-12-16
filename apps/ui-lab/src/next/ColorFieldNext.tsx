/**
 * UL1c: ColorField for the next look. The kit's ColorField draws the swatch from the committed
 * value only (commit on Enter / blur); here the swatch follows every keystroke once the text is a
 * valid colour. An invalid partial text keeps the last valid preview and turns invalid only on
 * commit (Enter / blur). Escape reverts.
 */
import { useState } from 'react';
import { parseHexColor, TextField } from '../kit';
import { InvalidGlyph, rowStateAttrs, type FieldStateProps } from './field-state';

export type ColorFieldNextProps = FieldStateProps & {
  value: string;
  onChange: (hex: string) => void;
  label: string;
};

type Draft = { text: string; base: string; preview: string; invalid: boolean };

export function ColorFieldNext(p: ColorFieldNextProps) {
  const [typed, setTyped] = useState<Draft | null>(null);
  const draft = typed && typed.base === p.value ? typed : null;
  const commit = () => {
    if (draft) {
      const hex = parseHexColor(draft.text);
      if (hex === null) setTyped({ ...draft, invalid: true, text: draft.text });
      else {
        if (hex !== p.value) p.onChange(hex);
        setTyped(null);
      }
    }
  };
  const revert = () => setTyped(null);
  const invalid = draft?.invalid === true || (p.invalid === true && !p.disabled);
  return (
    <span className="rr-row lfs-row" {...rowStateAttrs(p)}>
      <span
        className="rr-swatch"
        aria-hidden="true"
        style={{ background: draft ? draft.preview : p.value }}
      />
      <span className="lfs-wrap" style={{ width: '7em' }} {...rowStateAttrs({ invalid })}>
        <TextField
          aria-label={p.label}
          disabled={p.disabled}
          value={draft ? draft.text : p.value}
          invalid={invalid}
          onChange={(e) => {
            const text = e.target.value;
            const hex = parseHexColor(text);
            setTyped({
              text,
              base: p.value,
              preview: hex ?? draft?.preview ?? p.value,
              invalid: false,
            });
          }}
          onBlur={() => {
            commit();
            // an invalid text on blur: show the invalid state, then fall back to the committed value
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
            else if (e.key === 'Escape') revert();
          }}
        />
        {invalid && <InvalidGlyph end />}
      </span>
    </span>
  );
}
