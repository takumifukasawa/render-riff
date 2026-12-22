/**
 * The VFX panel header's Throttle: the shown effect's lane param `vfx.<lane>.throttle`, the same
 * one the Stage 3 panel's HUD and MIDI drive (last writer wins). It is not part of the effect file:
 * no `vfx.apply`, no undo step. Without a lane to drive the row says why, at the same height.
 *
 * `ThrottleRow` follows `hud.tick` (4 Hz) on its own, so a tick does not redraw the stack.
 */
import type { ParamValue } from '@render-riff/params';
import { useEngineEvent } from '../host/engine-client';
import type { EngineCommand, Stage3Hud } from '../host/protocol';
import { Slider } from '../kit';
import { useParamAccess } from '../param-access/use-param-access';
import { AUTOSHOW, sendStage3 } from '../stage3/stage3-shell';
import { ENTITY_OFF_WHY, STAGE3_CLOSED_WHY } from './not-running';
import type { ThrottleTarget } from './panel-model';

const NO_PARAMS: Record<string, ParamValue> = {};

export function ThrottleRowView(p: {
  target: ThrottleTarget;
  /** The stage-3 tick (null: the view is closed, its lanes do not run). */
  hud: Pick<Stage3Hud, 'params'> | null;
  send: (c: EngineCommand) => void;
}) {
  const params = useParamAccess(p.hud?.params ?? NO_PARAMS, p.send);
  const id = 'lane' in p.target ? `vfx.${p.target.lane}.throttle` : null;
  const value = id === null ? undefined : params.get(id);
  const why =
    'why' in p.target
      ? p.target.why
      : p.target.off
        ? ENTITY_OFF_WHY
        : p.hud === null
          ? STAGE3_CLOSED_WHY
          : 'Waiting for the lane…';
  return (
    <div className="rr-vfx-throttle" data-testid="vfx-stack-throttle-row">
      <span className="rr-readout">Throttle</span>
      {id !== null && typeof value === 'number' ? (
        <>
          <Slider
            min={0}
            max={1}
            step={0.01}
            typed={false}
            value={value}
            label="Throttle"
            testId="vfx-stack-throttle"
            onChange={(v) => params.set(id, v)}
          />
          <span className="rr-num-slot">{value.toFixed(2)}</span>
        </>
      ) : (
        <span
          className="rr-readout rr-readout-muted rr-vfx-throttle-why"
          data-testid="vfx-stack-throttle-why"
        >
          {why}
        </span>
      )}
    </div>
  );
}

export function ThrottleRow({ target }: { target: ThrottleTarget }) {
  const tick = useEngineEvent('hud.tick');
  const open = useEngineEvent('stage3.open')?.open ?? AUTOSHOW;
  return (
    <ThrottleRowView target={target} hud={open ? (tick?.stage3 ?? null) : null} send={sendStage3} />
  );
}
