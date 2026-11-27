// Render resolution control (decision 0011 #13, T404): the preset the host renders every view at
// (720p / 1080p / 4K / native). Changing it is the explicit action that reallocates the render
// targets (protocol `render.resolution`); the current value comes from the 4 Hz `hud.tick`.
import type { EngineCommand } from '../host/protocol';
import { getEngineClient, useEngineEvent } from '../host/engine-client';
import { RENDER_RESOLUTION_PRESETS, type RenderResolutionPreset } from '../host/render-resolution';

const LABEL: Record<RenderResolutionPreset, string> = {
  '720p': '720p',
  '1080p': '1080p',
  '4k': '4K',
  native: 'native',
};

const send = (cmd: EngineCommand) => getEngineClient().send(cmd);

export function RenderResolutionControl({ testId = 'render-resolution' }: { testId?: string }) {
  const render = useEngineEvent('hud.tick')?.engine.host.render;
  const size = render?.views[0];
  return (
    <div className="flex items-center gap-1" data-testid={testId}>
      <span className="text-neutral-400">render</span>
      {RENDER_RESOLUTION_PRESETS.map((p) => (
        <button
          key={p}
          type="button"
          data-testid={`${testId}-${p}`}
          aria-pressed={render?.preset === p}
          title={p === 'native' ? 'Render at the canvas pixel size (1:1)' : `Render at ${LABEL[p]}`}
          onClick={() => send({ type: 'render.resolution', preset: p })}
          className={`rounded px-1 ${render?.preset === p ? 'bg-emerald-600 text-white' : 'bg-neutral-700 text-neutral-300'}`}
        >
          {LABEL[p]}
        </button>
      ))}
      {size ? (
        <span className="text-neutral-500">
          {size.width}x{size.height}
        </span>
      ) : null}
    </div>
  );
}
