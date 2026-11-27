// Compact slider / colour controls shared by PostControl and GradeControl. Every control is a
// `param.set` on the host's post params (MIDI-bindable like the rest); the shown value follows
// the 4 Hz `hud.tick` except while dragging.
import { useState } from 'react';
import type { EngineCommand } from '../host/protocol';
import { getEngineClient } from '../host/engine-client';
import { colorValue, withComponent, type ColorSpec, type SliderSpec } from './post-param-model';

const send = (cmd: EngineCommand) => getEngineClient().send(cmd);

export function ParamSlider(p: {
  spec: Pick<SliderSpec, 'id' | 'label' | 'min' | 'max' | 'step'>;
  value: number;
  testId: string;
}) {
  const [drag, setDrag] = useState<number | null>(null);
  const shown = drag ?? p.value;
  return (
    <label className="flex items-center gap-1" title={`${p.spec.id} = ${shown} (MIDI-bindable)`}>
      <span className="text-neutral-400">{p.spec.label}</span>
      <input
        type="range"
        data-testid={p.testId}
        min={p.spec.min}
        max={p.spec.max}
        step={p.spec.step}
        value={shown}
        className="w-16"
        onChange={(e) => {
          const v = Number(e.target.value);
          setDrag(v);
          send({ type: 'param.set', id: p.spec.id, value: v });
        }}
        onPointerUp={() => setDrag(null)}
        onBlur={() => setDrag(null)}
      />
    </label>
  );
}

/** A linear RGB colour as three small sliders (components 0..max, the declared range). */
export function ParamColor(p: { spec: ColorSpec; value: unknown; testId: string }) {
  const [drag, setDrag] = useState<number[] | null>(null);
  const shown = drag ?? colorValue(p.value, p.spec.def);
  return (
    <span className="flex items-center gap-1" title={`${p.spec.id} (linear RGB)`}>
      <span className="text-neutral-400">{p.spec.label}</span>
      {(['r', 'g', 'b'] as const).map((c, i) => (
        <input
          key={c}
          type="range"
          data-testid={`${p.testId}-${c}`}
          aria-label={`${p.spec.label} ${c}`}
          min={0}
          max={p.spec.max}
          step={p.spec.max / 100}
          value={shown[i]}
          className="w-10"
          onChange={(e) => {
            const next = withComponent(shown, i, Number(e.target.value));
            setDrag(next);
            send({ type: 'param.set', id: p.spec.id, value: next });
          }}
          onPointerUp={() => setDrag(null)}
          onBlur={() => setDrag(null)}
        />
      ))}
    </span>
  );
}

/**
 * A collapsed group of controls (off by default). Opened, it floats above the operator panel
 * (which sits at the bottom edge) instead of growing it: the panel must not cover the editor.
 */
export function ParamGroup(p: { summary: string; testId: string; children: React.ReactNode }) {
  return (
    <details data-testid={p.testId} className="relative">
      <summary className="cursor-pointer text-neutral-400">{p.summary}</summary>
      <div className="border-vj-panel-border bg-vj-panel absolute bottom-full left-0 z-20 flex w-max max-w-[90vw] flex-wrap items-center gap-2 border p-2">
        {p.children}
      </div>
    </details>
  );
}
