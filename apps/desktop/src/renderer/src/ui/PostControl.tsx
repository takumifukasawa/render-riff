// Post chain control (T407, decision 0011 #17 / #18): bloom on / off and the tonemap mode, as
// `param.set` on the host's post params (`bloom.enabled`, `tonemap.mode`); the current values come
// from the 4 Hz `hud.tick`. The other post params (threshold, knee, intensity, spread, levels,
// tint, exposure; R404) are sliders in the collapsed "post params" group, same message.
import type { EngineCommand } from '../host/protocol';
import { getEngineClient, useEngineEvent } from '../host/engine-client';
import { TONEMAP_MODES } from '@render-riff/render-graph/standard';
import { ParamColor, ParamGroup, ParamSlider } from './PostSliders';
import { POST_COLORS, POST_SLIDERS } from './post-param-model';

const send = (cmd: EngineCommand) => getEngineClient().send(cmd);

const LABEL: Record<(typeof TONEMAP_MODES)[number], string> = {
  aces: 'ACES',
  narkowicz: 'Nark.',
  neutral: 'Neutral',
  none: 'none',
};

export function PostControl({ testId = 'post' }: { testId?: string }) {
  const post = useEngineEvent('hud.tick')?.engine.post;
  const bloom = post?.['bloom.enabled'] === true;
  const mode = post?.['tonemap.mode'];
  const btn = (on: boolean) =>
    `rounded px-1 ${on ? 'bg-emerald-600 text-white' : 'bg-neutral-700 text-neutral-300'}`;
  return (
    <div className="flex flex-wrap items-center gap-1" data-testid={testId}>
      <button
        type="button"
        data-testid={`${testId}-bloom`}
        aria-pressed={bloom}
        title="Bloom on / off (bloom.enabled)"
        onClick={() => send({ type: 'param.set', id: 'bloom.enabled', value: !bloom })}
        className={btn(bloom)}
      >
        bloom
      </button>
      <span className="text-neutral-400">tonemap</span>
      {TONEMAP_MODES.map((m) => (
        <button
          key={m}
          type="button"
          data-testid={`${testId}-tonemap-${m}`}
          aria-pressed={mode === m}
          title={`Tonemap: ${m} (tonemap.mode)`}
          onClick={() => send({ type: 'param.set', id: 'tonemap.mode', value: m })}
          className={btn(mode === m)}
        >
          {LABEL[m]}
        </button>
      ))}
      <ParamGroup summary="post params" testId={`${testId}-params`}>
        {POST_SLIDERS.map((sp) => (
          <ParamSlider
            key={sp.id}
            spec={sp}
            value={typeof post?.[sp.id] === 'number' ? (post[sp.id] as number) : sp.def}
            testId={`${testId}-${sp.key}`}
          />
        ))}
        {POST_COLORS.map((sp) => (
          <ParamColor key={sp.id} spec={sp} value={post?.[sp.id]} testId={`${testId}-${sp.key}`} />
        ))}
      </ParamGroup>
    </div>
  );
}
