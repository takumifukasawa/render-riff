// Render resolution control (decision 0011 #13, T404; inspector Render section since U03): the
// preset the host renders every view at (720p / 1080p / 4K / native). Changing it is the explicit
// action that reallocates the render targets (protocol `render.resolution`); the current value
// comes from the 4 Hz `hud.tick`.
import type { EngineCommand } from '../host/protocol';
import { getEngineClient, useEngineEvent } from '../host/engine-client';
import { RENDER_RESOLUTION_PRESETS, type RenderResolutionPreset } from '../host/render-resolution';
import { Segmented } from '../inspector/controls';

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
    <>
      <Segmented
        name="Render resolution"
        options={RENDER_RESOLUTION_PRESETS}
        value={render?.preset}
        onPick={(p) => send({ type: 'render.resolution', preset: p })}
        label={(p) => LABEL[p]}
        title={(p) =>
          p === 'native' ? 'Render at the canvas pixel size (1:1)' : `Render at ${LABEL[p]}`
        }
        testId={(p) => `${testId}-${p}`}
      />
      {size ? (
        <span className="text-vj-panel-fg-muted font-mono text-xs" data-testid={`${testId}-size`}>
          {size.width}x{size.height}
        </span>
      ) : null}
    </>
  );
}
