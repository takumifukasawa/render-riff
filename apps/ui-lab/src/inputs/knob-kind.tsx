/**
 * UL2e: the Knob kind of the Inputs lab (0..1, like a MIDI controller's knob). A card shows a
 * row-size knob and a 32 px one on the shared value; the Inspector rows show the row size.
 */
import { KnobNext, type KnobMode } from '../next/KnobNext';
import type { InputVariantProps } from './input-kinds';
import { defineKind } from './VariantBoard';

const knobVariant = (mode: KnobMode) =>
  function KnobVariant(p: InputVariantProps<number>) {
    const common = {
      label: p.label,
      value: p.value,
      onChange: p.onChange,
      mode,
      defaultValue: 0.5,
      disabled: p.disabled,
      invalid: p.invalid,
    };
    if (p.inRow) return <KnobNext {...common} />;
    return (
      <div className="lkn-pair">
        <KnobNext {...common} />
        <KnobNext {...common} label={`${p.label} (big)`} size="big" />
      </div>
    );
  };

export const KNOB_KIND = defineKind<number>({
  id: 'knob',
  title: 'Knob',
  label: 'Amount',
  initial: 0.42,
  readout: (v) => v.toFixed(3),
  variants: [
    {
      id: 'A',
      name: 'Knob + fader',
      note: 'Press: a fader shows beside the knob, its line at the pointer. Drag up / down; release hides it.',
      Component: knobVariant('fader'),
    },
    {
      id: 'B',
      name: 'Plain drag',
      note: 'Drag up / down on the knob (DAW way); a thin bar shows in the knob while dragging.',
      Component: knobVariant('plain'),
    },
    {
      id: 'C',
      name: 'Knob + fader, absolute',
      note: 'The fader opens at the knob; the value is where the pointer is on it. Click the knob to keep it open, then click the fader.',
      Component: knobVariant('absolute'),
    },
    {
      id: 'D',
      name: 'Enlarged in place',
      note: 'Press and drag: the knob scales up where it is (number in the centre; no fader, no gauge). Drag up / down; release shrinks it back.',
      Component: knobVariant('zoom'),
    },
  ],
});
