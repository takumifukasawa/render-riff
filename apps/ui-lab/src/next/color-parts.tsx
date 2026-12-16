/**
 * UL2a: parts shared by the three colour variants: the hex field (ColorFieldNext behaviour: the
 * value follows each valid keystroke, so the swatch previews live; Enter / blur commits, Escape
 * reverts, an invalid text shows the invalid state on Enter), the swatch (left half opaque, right
 * half with alpha over a checkerboard) and the drag feedback ticks of NumberFieldNext.
 */
import { useState, type CSSProperties, type ReactNode } from 'react';
import { TextField } from '../kit';
import { formatHex, formatOpaqueHex, hsvaFromHex, type Hsva } from './color-next-model';
import { tickGap } from './number-field-next-model';
import { SnapIcon } from './NumberFieldNext';
import type { ScrubDrag } from './use-scrub';
import { InvalidGlyph, rowStateAttrs, type FieldStateProps } from './field-state';

export type ColorNextProps = FieldStateProps & {
  /** Accessible name ("Base colour"). */
  label: string;
  value: Hsva;
  onChange: (c: Hsva) => void;
};

type Draft = { text: string; start: Hsva; invalid: boolean };

export type HexInputProps = ColorNextProps & {
  autoFocus?: boolean;
  /** Typing ended (commit or revert): the owner may switch back from text to its own display. */
  onDone?: () => void;
  className?: string;
};

export function HexInput(p: HexInputProps) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const shown = formatHex(p.value);
  const finish = () => {
    setDraft(null);
    p.onDone?.();
  };
  const commit = (fromBlur: boolean) => {
    if (!draft) return finish();
    if (hsvaFromHex(draft.text) !== null) return finish();
    // invalid: Enter keeps the text and shows the state; blur falls back to the last valid value
    if (fromBlur) {
      p.onChange(draft.start);
      finish();
    } else setDraft({ ...draft, invalid: true });
  };
  const invalid = draft?.invalid === true || (p.invalid === true && !p.disabled);
  return (
    <span className={`lfs-wrap ${p.className ?? ''}`} {...rowStateAttrs({ ...p, invalid })}>
      <TextField
        aria-label={p.label}
        disabled={p.disabled}
        autoFocus={p.autoFocus}
        spellCheck={false}
        value={draft ? draft.text : shown}
        invalid={invalid}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => {
          const text = e.target.value;
          const start = draft?.start ?? p.value;
          const c = hsvaFromHex(text, p.value);
          if (c) p.onChange(c);
          setDraft({ text, start, invalid: false });
        }}
        onBlur={() => commit(true)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit(false);
          else if (e.key === 'Escape') {
            if (draft) p.onChange(draft.start);
            finish();
          }
        }}
      />
      {invalid && <InvalidGlyph end />}
    </span>
  );
}

/** The fill of a swatch: left half opaque, right half with its alpha over the checkerboard. */
export function swatchStyle(c: Hsva): CSSProperties {
  const solid = formatOpaqueHex(c);
  const alpha = formatHex(c);
  return {
    backgroundImage: `linear-gradient(90deg, ${solid} 50%, transparent 50%), linear-gradient(${alpha}, ${alpha}), var(--lcn-checker)`,
  };
}

export function Swatch(p: {
  value: Hsva;
  label: string;
  onClick?: () => void;
  expanded?: boolean;
  disabled?: boolean;
  children?: ReactNode;
}) {
  if (!p.onClick)
    return <span className="lcn-swatch" aria-hidden="true" style={swatchStyle(p.value)} />;
  return (
    <button
      type="button"
      className="lcn-swatch"
      aria-label={p.label}
      title={p.label}
      aria-expanded={p.expanded}
      disabled={p.disabled}
      style={swatchStyle(p.value)}
      onClick={p.onClick}
    >
      {p.children}
    </button>
  );
}

/** Q held during a drag: a magnet glyph at the left end (no words). */
export function SnapGlyph() {
  return (
    <span className="lcn-snap-glyph" aria-hidden="true">
      <SnapIcon />
    </span>
  );
}

/** NumberFieldNext's drag feedback: ticks along the bottom edge, denser = faster, sliding. */
export function DragTicks({ drag }: { drag: ScrubDrag }) {
  return (
    <>
      <span
        className="lcn-ticks"
        data-x1={drag.exp === 0 || undefined}
        data-snap={drag.snap || undefined}
        style={
          {
            '--lnf-gap': `${tickGap(drag.exp)}px`,
            backgroundPosition: `${drag.offset}px 0`,
          } as CSSProperties
        }
      />
      {drag.snap && <SnapGlyph />}
    </>
  );
}
