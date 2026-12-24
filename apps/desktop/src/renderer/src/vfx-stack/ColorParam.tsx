/**
 * VO1: the parts of a colour row that the Inspector and the VFX panel share: the field (kit
 * ColorField + an intensity number, over three linear values) and the label that opens the R / G /
 * B rows. Who writes the values, and how a drag is previewed, is the owner's (`ColorEdit`).
 */
import { useRef, useState } from 'react';
import { ColorField, IconButton, NumberField } from '../kit';
import {
  shownColor,
  withHex,
  withIntensity,
  type ColorMemory,
  type ColorView,
  type Rgb,
} from './color-model';
import { isShownText, numberFieldSpec } from './strip-model';
import './color-param.css';

/** One transaction per drag (`begin` ... `end` / `cancel`) and one per other edit (`commit`). */
export type ColorEdit = {
  begin: () => void;
  move: (rgb: Rgb) => void;
  end: () => void;
  cancel: () => void;
  commit: (rgb: Rgb) => void;
};

/** Decimals of the intensity field. */
const PRECISION = 2;

export function ColorInput(p: {
  rgb: Rgb;
  /** The channels' upper bound = the largest intensity. */
  max: number | undefined;
  /** Accessible name of the hex field; the intensity's is `<label> intensity`. */
  label: string;
  /** Other words for the intensity (a row beside it may be called the same). */
  intensity?: { label: string; tip: string };
  testId: string;
  disabled?: boolean;
  invalid?: boolean;
  edit: ColorEdit;
}) {
  const { edit } = p;
  const [memory, setMemory] = useState<ColorMemory>(null);
  const { view, origin } = shownColor(p.rgb, memory);
  /** The view a drag started from: every move is computed from it. */
  const from = useRef<{ view: ColorView; origin: ColorView; memory: ColorMemory } | null>(null);

  const next = (
    how: (view: ColorView, origin: ColorView) => ColorView,
    send: (rgb: Rgb) => void,
  ) => {
    const at = from.current ?? { view, origin };
    const mine = how(at.view, at.origin);
    setMemory({ mine, origin: at.origin });
    // black at another intensity: nothing to write
    if (from.current || mine.rgb.some((v, i) => v !== view.rgb[i])) send(mine.rgb);
  };
  const drag = {
    onDragStart: () => {
      from.current = { view, origin, memory };
      edit.begin();
    },
    onDragEnd: () => {
      from.current = null;
      edit.end();
    },
    onDragCancel: () => {
      if (from.current) setMemory(from.current.memory);
      from.current = null;
      edit.cancel();
    },
  };
  const max = Math.max(1, p.max ?? Infinity);
  const toIntensity = (v: number) => (view: ColorView, origin: ColorView) =>
    withIntensity(view, Math.min(max, Math.max(1, v)), origin);
  const spec = numberFieldSpec({ type: 'float', min: 1, max: p.max });
  return (
    <div className="rr-color-param">
      <ColorField
        label={p.label}
        testId={`${p.testId}-hex`}
        value={view.hex}
        disabled={p.disabled}
        onChange={(hex) => next((v, o) => withHex(v, hex, o), edit.commit)}
        onDrag={(hex) => next((v, o) => withHex(v, hex, o), edit.move)}
        {...drag}
      />
      <NumberField
        label={p.intensity?.label ?? `${p.label} intensity`}
        tip={p.intensity?.tip ?? 'Intensity: the colour is multiplied by it (above 1 = HDR)'}
        testId={`${p.testId}-intensity`}
        value={view.intensity}
        step={spec.step}
        precision={PRECISION}
        unit="x"
        min={1}
        max={p.max === undefined ? undefined : max}
        disabled={p.disabled}
        invalid={p.invalid}
        onDrag={(v) => next(toIntensity(v), edit.move)}
        onSubmit={(v) => {
          if (!isShownText(v, view.intensity, PRECISION)) next(toIntensity(v), edit.commit);
        }}
        {...drag}
      />
    </div>
  );
}

/** The label of a colour row: ▸ opens its R / G / B rows. */
export function ColorLabel(p: {
  text: string;
  open: boolean;
  onToggle: () => void;
  /** Id of the element that holds the R / G / B rows. */
  controls: string;
  testId: string;
}) {
  return (
    <span className="rr-color-label">
      <IconButton
        variant="ghost"
        className="rr-color-open"
        label={p.open ? `Hide R G B of ${p.text}` : `Show R G B of ${p.text}`}
        aria-expanded={p.open}
        aria-controls={p.controls}
        data-testid={p.testId}
        onClick={p.onToggle}
      >
        <span className="rr-chevron" data-open={p.open} aria-hidden="true" />
      </IconButton>
      <span className="rr-truncate">{p.text}</span>
    </span>
  );
}
