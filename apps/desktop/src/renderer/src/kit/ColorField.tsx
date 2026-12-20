/**
 * ColorField (UI06; K3: inside it is vernia-ui's ColorField). A colour as `#rrggbb` text with a
 * swatch, no native colour input (decision 0017): Enter / blur commits a valid hex (one onChange,
 * so one undo step), Escape restores the committed colour, text that is no colour is dropped on
 * Enter / blur (vernia-ui `invalidCommit="revert"`). K3b: the swatch opens vernia-ui's picker
 * popover (portaled, so the Inspector's scroll does not clip it). A picker drag is one transaction
 * when the owner passes the drag callbacks (like NumberField: onDragStart -> onDrag... -> onDragEnd /
 * onDragCancel / onDragLost); without them every change is an onChange. An arrow key or a
 * recent-colour click is one onChange. While the popover is open it holds the Escape claim (FX1),
 * so the first Escape closes it (restoring the colour at open) and does not deselect. Escape
 * during a picker drag: vernia-ui 0.3.3 closes the popover (restoring the colour at open, as one
 * more drag update) and the drag then ends as `lost`, which this wrapper reports as onDragCancel
 * (it saw the Escape). A real capture loss stays onDragLost. Without a drag callback pair an
 * Escape is just the popover restore (one onChange). The test ids sit on the input and the swatch.
 */
import { useEffect, useLayoutEffect, useRef } from 'react';
import { ColorField as VerniaColorField, type DragEnd } from 'vernia-ui';
import { addEscapeClaim } from './escape-claims';

/** `#rgb` / `#rrggbb` (with or without `#`) as lower-case `#rrggbb`; anything else = null. */
export function parseHexColor(text: string): string | null {
  const m = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(text.trim());
  if (!m) return null;
  const h = m[1]!.toLowerCase();
  return `#${h.length === 3 ? [...h].map((c) => c + c).join('') : h}`;
}

/** A field's own popover (portaled to the body): its swatch says it is open, the dialog has its label. */
function ownPopoverOf(row: HTMLElement | null, label: string): HTMLElement | null {
  if (row?.querySelector('.vn-color-swatch')?.getAttribute('aria-expanded') !== 'true') return null;
  const pops = [...document.querySelectorAll<HTMLElement>('.vn-color-popover')];
  return pops.find((el) => el.getAttribute('aria-label') === label) ?? null;
}

export type ColorFieldProps = {
  value: string;
  onChange: (hex: string) => void;
  /** Accessible name of the text field. */
  label: string;
  testId?: string;
  disabled?: boolean;
  /** A picker drag (plane / hue / H S V) as one transaction; all optional (see the file note). */
  onDragStart?: () => void;
  onDrag?: (hex: string) => void;
  onDragEnd?: () => void;
  onDragCancel?: () => void;
  /** The pointer capture was taken away mid-drag. Absent: `onDragEnd`. */
  onDragLost?: () => void;
};

export function ColorField(p: ColorFieldProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const dragging = useRef(false);
  const escaped = useRef(false);
  // FX1: while this field's picker popover is open, Escape is its own
  const { label } = p;
  useEffect(() => addEscapeClaim(() => ownPopoverOf(ref.current, label) !== null), [label]);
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
  const end = (how: DragEnd) => {
    if (!dragging.current) return;
    dragging.current = false;
    const wasEscape = escaped.current;
    escaped.current = false;
    if (how === 'commit') p.onDragEnd?.();
    else if (how === 'cancel' || wasEscape) p.onDragCancel?.();
    else (p.onDragLost ?? p.onDragEnd)?.();
  };
  return (
    <span
      ref={ref}
      className="rr-color-field"
      onKeyDownCapture={(e) => {
        if (e.key === 'Escape' && dragging.current) escaped.current = true;
      }}
      onKeyDown={(e) => {
        // the swatch keeps focus after a click, outside the popover: hand its Escape to the popover
        if (e.key !== 'Escape' || e.defaultPrevented) return;
        const pop = ownPopoverOf(ref.current, p.label);
        if (!pop) return;
        e.preventDefault();
        e.stopPropagation();
        pop.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
        pop
          .querySelector<HTMLElement>('[tabindex="0"]')
          ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      }}
    >
      <VerniaColorField
        label={p.label}
        disabled={p.disabled}
        value={p.value}
        invalidCommit="revert"
        picker
        onChange={(hex) => {
          if (dragging.current && p.onDrag) p.onDrag(hex);
          else p.onChange(hex);
        }}
        onDragStart={() => {
          if (!p.onDragStart) return;
          dragging.current = true;
          escaped.current = false;
          p.onDragStart();
        }}
        onDragEnd={end}
      />
    </span>
  );
}
