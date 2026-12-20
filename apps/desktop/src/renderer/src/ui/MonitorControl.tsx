// Monitor windows + scene view controls (T421, decision 0011 #4; inspector Render section since
// U03): open / close the Game monitor window (SM01 removed the Scene one), and the scene view's post toggle,
// resolution scale and rate divisor. Every action is a protocol message (`monitor.setOpen`,
// `scene.settings`); the state shown is the engine side's (`monitor.state`). The monitors are
// views of the stage-3 runtime: their buttons are disabled while the stage-3 view is closed (the
// engine refuses / closes them then, R401).
import type { EngineCommand } from '../host/protocol';
import { getEngineClient, useEngineEvent } from '../host/engine-client';
import { MONITOR_NAMES } from '../../../shared/monitors';
import { SCENE_DIVISORS, SCENE_SCALES } from '../host/scene-settings';
import { PressButton, Segmented, Toggle } from '../inspector/controls';

const send = (cmd: EngineCommand) => getEngineClient().send(cmd);

const LABEL = { game: 'Game' } as const;
const T = 'monitor';

/** Monitor window open toggles (Game). */
export function MonitorWindowsControl() {
  const s = useEngineEvent('monitor.state');
  const stage3Open = useEngineEvent('stage3.open')?.open ?? false;
  return (
    <>
      {MONITOR_NAMES.map((m) => {
        const open = s?.open[m] ?? false;
        return (
          <PressButton
            key={m}
            on={open}
            testId={`${T}-${m}`}
            disabled={!open && !stage3Open}
            title={
              !open && !stage3Open
                ? `Open the stage-3 view first (the ${LABEL[m]} monitor shows one of its views)`
                : `${open ? 'Close' : 'Open'} the ${LABEL[m]} monitor window`
            }
            onClick={() => send({ type: 'monitor.setOpen', monitor: m, open: !open })}
          >
            {LABEL[m]}
          </PressButton>
        );
      })}
    </>
  );
}

const useScene = () => useEngineEvent('monitor.state')?.scene;

export function ScenePostControl() {
  const on = useScene()?.post ?? true;
  return (
    <Toggle
      on={on}
      testId={`${T}-scene-post`}
      title="Scene view: run the post queue (same look as the game view)"
      onClick={() => send({ type: 'scene.settings', settings: { post: !on } })}
    />
  );
}

export function SceneScaleControl() {
  const scene = useScene();
  return (
    <Segmented
      name="Scene view resolution"
      options={SCENE_SCALES}
      value={scene?.scale}
      onPick={(v) => send({ type: 'scene.settings', settings: { scale: v } })}
      label={(v) => `x${v}`}
      title={(v) => `Scene view resolution x${v}`}
      testId={(v) => `${T}-scene-scale-${v}`}
    />
  );
}

export function SceneRateControl() {
  const scene = useScene();
  return (
    <Segmented
      name="Scene view update rate"
      options={SCENE_DIVISORS}
      value={scene?.divisor}
      onPick={(v) => send({ type: 'scene.settings', settings: { divisor: v } })}
      label={(v) => `1/${v}`}
      title={(v) => (v === 1 ? 'Scene view every frame' : `Scene view every ${v}th frame`)}
      testId={(v) => `${T}-scene-rate-${v}`}
    />
  );
}
