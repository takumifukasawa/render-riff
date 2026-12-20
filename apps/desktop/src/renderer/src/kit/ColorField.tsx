/**
 * ColorField (UI06; K3: inside it is vernia-ui's ColorField). A colour as `#rrggbb` text with a
 * swatch, no native colour input (decision 0017): Enter / blur commits a valid hex (one onChange,
 * so one undo step), Escape restores the committed colour. vernia-ui keeps an invalid text on
 * screen after Enter / blur; the kit contract restores the colour, so Enter on junk or leaving the
 * field remounts the vernia part (its typed state resets). The test ids sit on the input and the swatch.
 */
import { useLayoutEffect, useRef, useState } from 'react';
import { ColorField as VerniaColorField, parseOpaqueColor } from 'vernia-ui';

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
  const [epoch, setEpoch] = useState(0);
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const row = ref.current;
    if (!row) return;
    const set = (el: Element | null, id: string | undefined) => {
      if (!el) return;
      if (id) el.setAttribute('data-testid', id);
      else el.removeAttribute('data-testid');
    };
    set(row.querySelector('input'), p.testId);
    set(row.querySelector('.vn-color-swatch'), p.testId ? `${p.testId}-swatch` : undefined);
  });
  return (
    <span
      ref={ref}
      className="rr-color-field"
      onKeyDown={(e) => {
        // runs after vernia-ui's own handler: an Enter on text that is no colour restores it
        if (e.key === 'Enter' && e.target instanceof HTMLInputElement)
          if (parseOpaqueColor(e.target.value) === null) setEpoch((n) => n + 1);
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setEpoch((n) => n + 1);
      }}
    >
      <VerniaColorField
        key={epoch}
        label={p.label}
        disabled={p.disabled}
        value={p.value}
        onChange={p.onChange}
      />
    </span>
  );
}
