// Grade + full-pass controls (T409, decision 0011 #8 / #18): Recolor on / off, Blackout, Vignette,
// chromatic aberration and LUT strength sliders (`grade.*` params), and the full fragment pass
// (`fullpass.enabled`, placement, blend, scale). All are `param.set` on the host's post params
// (MIDI-bindable like the rest); current values come from the 4 Hz `hud.tick`. The LUT file is
// chosen by the `grade.lut` command (path under the sketches root).
import { useState } from 'react';
import type { EngineCommand } from '../host/protocol';
import { getEngineClient, useEngineEvent } from '../host/engine-client';
import { FULL_PASS_BLENDS, FULL_PASS_MODES } from '@render-riff/render-graph/standard';

const send = (cmd: EngineCommand) => getEngineClient().send(cmd);

const btn = (on: boolean) =>
  `rounded px-1 ${on ? 'bg-emerald-600 text-white' : 'bg-neutral-700 text-neutral-300'}`;

function Slider(p: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  testId: string;
}) {
  const [drag, setDrag] = useState<number | null>(null);
  const shown = drag ?? p.value;
  return (
    <label className="flex items-center gap-1" title={`${p.id} (MIDI-bindable)`}>
      <span className="text-neutral-400">{p.label}</span>
      <input
        type="range"
        data-testid={p.testId}
        min={p.min}
        max={p.max}
        step={p.step}
        value={shown}
        className="w-16"
        onChange={(e) => {
          const v = Number(e.target.value);
          setDrag(v);
          send({ type: 'param.set', id: p.id, value: v });
        }}
        onPointerUp={() => setDrag(null)}
        onBlur={() => setDrag(null)}
      />
    </label>
  );
}

export function GradeControl({ testId = 'grade' }: { testId?: string }) {
  const post = useEngineEvent('hud.tick')?.engine.post;
  const num = (id: string, d = 0) => (typeof post?.[id] === 'number' ? (post[id] as number) : d);
  const recolor = post?.['grade.recolor.enabled'] === true;
  const full = post?.['fullpass.enabled'] === true;
  const mode = post?.['fullpass.mode'];
  const blend = post?.['fullpass.blend'];
  const scale = num('fullpass.scale', 1);
  const lutError = post?.['grade.lut.error'];
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid={testId}>
      <button
        type="button"
        data-testid={`${testId}-recolor`}
        aria-pressed={recolor}
        title="Recolor on / off (grade.recolor.enabled)"
        onClick={() => send({ type: 'param.set', id: 'grade.recolor.enabled', value: !recolor })}
        className={btn(recolor)}
      >
        recolor
      </button>
      <Slider
        testId={`${testId}-blackout`}
        id="grade.blackout"
        label="blackout"
        value={num('grade.blackout')}
        min={0}
        max={1}
        step={0.01}
      />
      <Slider
        testId={`${testId}-vignette`}
        id="grade.vignette.intensity"
        label="vignette"
        value={num('grade.vignette.intensity')}
        min={0}
        max={1}
        step={0.01}
      />
      <Slider
        testId={`${testId}-ca`}
        id="grade.ca.amount"
        label="CA"
        value={num('grade.ca.amount')}
        min={0}
        max={0.05}
        step={0.001}
      />
      <Slider
        testId={`${testId}-lut`}
        id="grade.lut.strength"
        label="LUT"
        value={num('grade.lut.strength')}
        min={0}
        max={1}
        step={0.01}
      />
      <input
        type="text"
        data-testid={`${testId}-lut-path`}
        placeholder="LUT: sketch/file.cube"
        title="Path of a .cube LUT under the sketches root; Enter loads it, empty clears (grade.lut)"
        defaultValue={typeof post?.['grade.lut.path'] === 'string' ? post['grade.lut.path'] : ''}
        className="w-36 rounded bg-neutral-800 px-1 text-neutral-200"
        onKeyDown={(e) => {
          if (e.key === 'Enter') send({ type: 'grade.lut', path: e.currentTarget.value.trim() });
          e.stopPropagation(); // typing here is not a stage-3 / layout shortcut
        }}
      />
      {typeof lutError === 'string' && lutError !== '' && (
        <span className="text-red-400" data-testid={`${testId}-lut-error`}>
          {lutError}
        </span>
      )}
      <button
        type="button"
        data-testid={`${testId}-full`}
        aria-pressed={full}
        title="Full fragment pass on / off (fullpass.enabled)"
        onClick={() => send({ type: 'param.set', id: 'fullpass.enabled', value: !full })}
        className={btn(full)}
      >
        full pass
      </button>
      {FULL_PASS_MODES.map((m) => (
        <button
          key={m}
          type="button"
          data-testid={`${testId}-full-${m}`}
          aria-pressed={mode === m}
          title={`Full pass placement: ${m} (fullpass.mode)`}
          onClick={() => send({ type: 'param.set', id: 'fullpass.mode', value: m })}
          className={btn(mode === m)}
        >
          {m}
        </button>
      ))}
      {FULL_PASS_BLENDS.map((b) => (
        <button
          key={b}
          type="button"
          data-testid={`${testId}-full-${b}`}
          aria-pressed={blend === b}
          title={`Full pass blend: ${b} (fullpass.blend)`}
          onClick={() => send({ type: 'param.set', id: 'fullpass.blend', value: b })}
          className={btn(blend === b)}
        >
          {b}
        </button>
      ))}
      {[1, 0.5, 0.25].map((sc) => (
        <button
          key={sc}
          type="button"
          data-testid={`${testId}-full-scale-${sc}`}
          aria-pressed={scale === sc}
          title={`Full pass resolution scale ${sc} (fullpass.scale)`}
          onClick={() => send({ type: 'param.set', id: 'fullpass.scale', value: sc })}
          className={btn(scale === sc)}
        >
          x{sc}
        </button>
      ))}
    </div>
  );
}
