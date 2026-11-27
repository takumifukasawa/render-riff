// Monitor windows + scene view controls (T421, decision 0011 #4): open / close the Game and Scene
// monitor windows, and the scene view's post toggle, resolution scale and rate divisor. Every
// action is a protocol message (`monitor.setOpen`, `scene.settings`); the state shown is the
// engine side's (`monitor.state`). The monitors are views of the stage-3 runtime: their buttons
// are disabled while the stage-3 view is closed (the engine refuses / closes them then, R401).
import type { EngineCommand, MonitorState } from '../host/protocol';
import { getEngineClient, useEngineEvent } from '../host/engine-client';
import { MONITOR_NAMES } from '../../../shared/monitors';
import { SCENE_DIVISORS, SCENE_SCALES } from '../host/scene-settings';

const send = (cmd: EngineCommand) => getEngineClient().send(cmd);

const LABEL = { game: 'Game', scene: 'Scene' } as const;

const btn = (on: boolean) =>
  `rounded px-1 ${on ? 'bg-emerald-600 text-white' : 'bg-neutral-700 text-neutral-300'}`;

export function MonitorControl({ testId = 'monitor' }: { testId?: string }) {
  const s: MonitorState | null = useEngineEvent('monitor.state');
  const scene = s?.scene;
  const stage3Open = useEngineEvent('stage3.open')?.open ?? false;
  return (
    <div className="flex flex-wrap items-center gap-1" data-testid={testId}>
      <span className="text-neutral-400">monitor</span>
      {MONITOR_NAMES.map((m) => {
        const open = s?.open[m] ?? false;
        return (
          <button
            key={m}
            type="button"
            data-testid={`${testId}-${m}`}
            aria-pressed={open}
            disabled={!open && !stage3Open}
            title={
              !open && !stage3Open
                ? `Open the stage-3 view first (the ${LABEL[m]} monitor shows one of its views)`
                : `${open ? 'Close' : 'Open'} the ${LABEL[m]} monitor window`
            }
            onClick={() => send({ type: 'monitor.setOpen', monitor: m, open: !open })}
            className={`${btn(open)} disabled:opacity-40`}
          >
            {LABEL[m]}
          </button>
        );
      })}
      <span className="ml-1 text-neutral-400">scene</span>
      <button
        type="button"
        data-testid={`${testId}-scene-post`}
        aria-pressed={scene?.post ?? true}
        title="Scene view: run the post queue (same look as the game view)"
        onClick={() => send({ type: 'scene.settings', settings: { post: !(scene?.post ?? true) } })}
        className={btn(scene?.post ?? true)}
      >
        post
      </button>
      {SCENE_SCALES.map((v) => (
        <button
          key={`s${v}`}
          type="button"
          data-testid={`${testId}-scene-scale-${v}`}
          aria-pressed={scene?.scale === v}
          title={`Scene view resolution x${v}`}
          onClick={() => send({ type: 'scene.settings', settings: { scale: v } })}
          className={btn(scene?.scale === v)}
        >
          x{v}
        </button>
      ))}
      {SCENE_DIVISORS.map((v) => (
        <button
          key={`d${v}`}
          type="button"
          data-testid={`${testId}-scene-rate-${v}`}
          aria-pressed={scene?.divisor === v}
          title={v === 1 ? 'Scene view every frame' : `Scene view every ${v}th frame`}
          onClick={() => send({ type: 'scene.settings', settings: { divisor: v } })}
          className={btn(scene?.divisor === v)}
        >
          1/{v}
        </button>
      ))}
    </div>
  );
}
