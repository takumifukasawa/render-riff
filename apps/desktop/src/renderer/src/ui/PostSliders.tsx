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
 * A collapsed group of controls (off by default). Opened, it takes its own row inside the
 * Controls panel (U02: the panel is a dock panel that scrolls, so it never covers the editor; a
 * popup floating above it would be clipped by the panel).
 */
export function ParamGroup(p: { summary: string; testId: string; children: React.ReactNode }) {
  return (
    <details data-testid={p.testId} className="open:basis-full">
      <summary className="cursor-pointer text-neutral-400">{p.summary}</summary>
      <div className="border-vj-panel-border bg-vj-panel mt-1 flex max-w-full flex-wrap items-center gap-2 border p-2">
        {p.children}
      </div>
    </details>
  );
}
