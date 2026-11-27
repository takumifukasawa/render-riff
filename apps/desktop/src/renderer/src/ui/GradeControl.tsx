// Grade + full-pass controls (T409, decision 0011 #8 / #18): Recolor on / off, Blackout, Vignette,
// chromatic aberration and LUT strength sliders (`grade.*` params), and the full fragment pass
// (`fullpass.enabled`, placement, blend, scale). All are `param.set` on the host's post params
// (MIDI-bindable like the rest); current values come from the 4 Hz `hud.tick`. The LUT file is
// chosen by the `grade.lut` command (path under the sketches root). The collapsed "grade params" /
// "full pass params" groups hold the rest (R404): recolor amount + colours, vignette smoothness,
// CA radial, `grade.user0..3` and `fullpass.p0..7` (= `rrParam(i)` in the user shaders).
import { useState } from 'react';
import type { EngineCommand } from '../host/protocol';
import { getEngineClient, useEngineEvent } from '../host/engine-client';
import { FULL_PASS_BLENDS, FULL_PASS_MODES } from '@render-riff/render-graph/standard';
import { ParamColor, ParamGroup, ParamSlider } from './PostSliders';
import { FULL_PASS_SLIDERS, GRADE_COLORS, GRADE_SLIDERS, sliderSpec } from './post-param-model';

const send = (cmd: EngineCommand) => getEngineClient().send(cmd);

const BLACKOUT = sliderSpec('grade.blackout');
const VIGNETTE = sliderSpec('grade.vignette.intensity', 'vignette');
const CA = sliderSpec('grade.ca.amount', 'CA');
const LUT_STRENGTH = sliderSpec('grade.lut.strength', 'LUT');

const btn = (on: boolean) =>
  `rounded px-1 ${on ? 'bg-emerald-600 text-white' : 'bg-neutral-700 text-neutral-300'}`;

export function GradeControl({ testId = 'grade' }: { testId?: string }) {
  const post = useEngineEvent('hud.tick')?.engine.post;
  const num = (id: string, d = 0) => (typeof post?.[id] === 'number' ? (post[id] as number) : d);
  const recolor = post?.['grade.recolor.enabled'] === true;
  const full = post?.['fullpass.enabled'] === true;
  const mode = post?.['fullpass.mode'];
  const blend = post?.['fullpass.blend'];
  const scale = num('fullpass.scale', 1);
  const lutError = post?.['grade.lut.error'];
  // controlled: shows the LUT the engine reports (also after an editor reload); typing is a draft
  // until blur, so the text is not overwritten by a hud.tick while it is being edited
  const lutPath = typeof post?.['grade.lut.path'] === 'string' ? post['grade.lut.path'] : '';
  const [lutDraft, setLutDraft] = useState<string | null>(null);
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
      <ParamSlider testId={`${testId}-blackout`} spec={BLACKOUT} value={num('grade.blackout')} />
      <ParamSlider
        testId={`${testId}-vignette`}
        spec={VIGNETTE}
        value={num('grade.vignette.intensity')}
      />
      <ParamSlider testId={`${testId}-ca`} spec={CA} value={num('grade.ca.amount')} />
      <ParamSlider testId={`${testId}-lut`} spec={LUT_STRENGTH} value={num('grade.lut.strength')} />
      <input
        type="text"
        data-testid={`${testId}-lut-path`}
        placeholder="LUT: sketch/file.cube"
        title="Path of a .cube LUT under the sketches root; Enter loads it, empty clears (grade.lut)"
        value={lutDraft ?? lutPath}
        onChange={(e) => setLutDraft(e.target.value)}
        onBlur={() => setLutDraft(null)}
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
      <ParamGroup summary="grade params" testId={`${testId}-params`}>
        {GRADE_SLIDERS.map((sp) => (
          <ParamSlider
            key={sp.id}
            spec={sp}
            value={num(sp.id, sp.def)}
            testId={`${testId}-${sp.key}`}
          />
        ))}
        {GRADE_COLORS.map((sp) => (
          <ParamColor key={sp.id} spec={sp} value={post?.[sp.id]} testId={`${testId}-${sp.key}`} />
        ))}
      </ParamGroup>
      <ParamGroup summary="full pass params" testId={`${testId}-full-params`}>
        {FULL_PASS_SLIDERS.map((sp) => (
          <ParamSlider
            key={sp.id}
            spec={sp}
            value={num(sp.id, sp.def)}
            testId={`${testId}-${sp.key}`}
          />
        ))}
      </ParamGroup>
    </div>
  );
}
