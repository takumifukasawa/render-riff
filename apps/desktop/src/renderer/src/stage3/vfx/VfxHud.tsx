// Operator-layer HUD for the VFX lanes: per lane an on/off toggle and a Throttle slider (the same
// registry params the MIDI targets drive: last writer wins, the HUD shows the current value),
// awake/asleep, alive count, lane GPU ms (timestamp-query; "cpu" = fallback encode time), update
// revision, and which function has compile errors (also when another is open in the editor).
// Fed by the engine's 4 Hz `hud.tick` (T403: stats + param values arrive as data; writes go out
// as `param.set` / `free.reanchor` messages). Present in release builds (an operator control).
import { useRef, useState } from 'react';
import { Button, Slider, Tooltip } from '../../kit';
import type { ParamValue } from '@render-riff/params';
import { FREE_PARTICLES_LANE_ID } from '@render-riff/features';
import type { EngineCommand, Stage3Hud } from '../../host/protocol';
import type { VfxLaneStats } from './vfx-layer';

type FreeParticlesStats = Stage3Hud['free'];
import {
  functionErrors,
  laneFunctionIds,
  FIELD_LANE_ID,
  laneControlSpecs,
  readLane,
  setLaneThrottle,
  toggleLane,
  type FunctionError,
  type LaneControlSpec,
  type LaneState,
  type ParamAccess,
} from './lane-controls';
import {
  createParamOverlay,
  readParamOverlay,
  tickParamOverlay,
  writeParamOverlay,
} from './param-overlay';

export interface VfxHudSources {
  /** The VfxLayer's lanes. */
  stats: () => VfxLaneStats[];
  /** Free-particles lane (draw + sleep + GPU ms). */
  free: () => FreeParticlesStats;
  /** The params the MIDI targets drive (read / write). */
  registry: ParamAccess;
  /** Diagnostics per editable function id (all of them, not only the open one). */
  diagnostics: (functionId: string) => readonly { message: string }[];
}

interface Row {
  spec: LaneControlSpec;
  state: LaneState;
  text: string;
  error: FunctionError | null;
}

const ms = (v: number | null, timing: string) => `${timing} ${v === null ? '-' : v.toFixed(3)} ms`;

function laneText(r: VfxLaneStats): string {
  return (
    `${r.sleeping ? 'asleep' : 'awake'} · alive ${r.alive ?? '-'}/${r.capacity}` +
    (r.trails
      ? ` · strips ${r.trails.strips ?? '-'}/${r.trails.stripCapacity} · ev ${r.trails.events ?? '-'}${r.trails.dropped ? ` (-${r.trails.dropped})` : ''}`
      : '') +
    ` · ${ms(r.ms, r.timing)}` +
    (r.error ? ` · ${r.error}` : '')
  );
}

export function freeText(s: FreeParticlesStats): string {
  return `${s.sleeping ? 'asleep (sim paused)' : 'awake'} · drawn ${s.drawn}/${s.count} · ${ms(s.ms, s.timing)}`;
}

export function collectRows(src: VfxHudSources): Row[] {
  const lanes = src.stats();
  const specs = laneControlSpecs(lanes.map((l) => l.id));
  const fns = new Map(
    specs.map(
      (s) =>
        [
          s.id,
          laneFunctionIds(
            s,
            lanes.find((l) => l.id === s.id),
          ),
        ] as const,
    ),
  );
  const errs = functionErrors([...new Set([...fns.values()].flat())], src.diagnostics);
  const free = src.free();
  // a lane whose params the tick does not carry yet (just added to the scene) gets its row on a
  // later tick; reading it now would throw and take the editor down
  const known = specs.filter((s) => src.registry.get((s.throttle ?? s.enabled)!) !== undefined);
  return known.map((spec) => {
    const state = readLane(src.registry, spec);
    const lane = lanes.find((l) => l.id === spec.id);
    // The field's own line lives in the bottom-left status panel (T316): its row keeps the toggle.
    const text = lane ? laneText(lane) : spec.id === FIELD_LANE_ID ? '' : freeText(free);
    return {
      spec,
      state,
      text,
      error:
        fns
          .get(spec.id)!
          .map((id) => errs.get(id))
          .find((e) => e !== undefined) ?? null,
    };
  });
}

/**
 * The HUD's params: the tick's values with this HUD's own writes laid over them until a tick
 * carries them (param-overlay.ts: a stale tick must not undo a click / key press); writes go to
 * the engine as `param.set`.
 */
function useParamAccess(
  values: Record<string, ParamValue>,
  send: (c: EngineCommand) => void,
): ParamAccess {
  const [stored, setStored] = useState(() => createParamOverlay(values));
  // a new tick: fold it in during render (React's "adjust state on a prop change" pattern)
  let overlay = stored;
  if (stored.base !== values) {
    overlay = tickParamOverlay(stored, values);
    setStored(overlay);
  }
  return {
    get: (id) => readParamOverlay(overlay, id),
    set: (id, value) => {
      setStored((prev) =>
        writeParamOverlay(prev.base === values ? prev : tickParamOverlay(prev, values), id, value),
      );
      send({ type: 'param.set', id, value });
    },
  };
}

export function VfxHud({
  hud,
  send,
  diagnostics,
  variant = 'overlay',
}: {
  hud: Stage3Hud;
  send: (c: EngineCommand) => void;
  /** `overlay`: absolute bottom-right over the image (Show, 32 px targets); `panel`: in flow (Stage 3 panel). */
  variant?: 'panel' | 'overlay';
  diagnostics: (functionId: string) => readonly { message: string }[];
}) {
  const registry = useParamAccess(hud.params, send);
  const memory = useRef(new Map<string, number>());
  const rows = collectRows({ stats: () => hud.lanes, free: () => hud.free, registry, diagnostics });
  const overlay = variant === 'overlay';
  const src = { registry, reanchorFree: () => send({ type: 'free.reanchor' }) };
  return (
    <div
      data-layer="operator"
      data-testid="vfx-hud"
      className={
        overlay
          ? 'bg-vj-surface-overlay text-vj-overlay-fg text-vj-xs rr-hud-max absolute right-2 bottom-2 z-20 rounded px-2 py-1 font-mono'
          : 'bg-vj-surface-scrim rounded px-2 py-1'
      }
    >
      {rows.map((r) => (
        <div key={r.spec.id} data-testid={`vfx-row-${r.spec.id}`} className="mb-0.5">
          <div className="flex items-center gap-1">
            <Button
              variant={r.state.on ? 'primary' : 'default'}
              data-testid={`lane-toggle-${r.spec.id}`}
              aria-pressed={r.state.on}
              tip={`${r.spec.id}: ${r.state.on ? 'on (click: off)' : 'off (click: on)'}`}
              className="rr-num-slot"
              onClick={() => {
                toggleLane(src.registry, r.spec, memory.current);
              }}
            >
              {r.state.on ? 'on' : 'off'}
            </Button>
            <span className="w-28 truncate">{r.spec.id}</span>
            {r.state.throttle !== null ? (
              <>
                <span className="rr-slider-compact">
                  <Slider
                    min={0}
                    max={1}
                    step={0.01}
                    typed={false}
                    value={r.state.throttle}
                    testId={`lane-throttle-${r.spec.id}`}
                    label={`${r.spec.id} throttle`}
                    onChange={(v) => {
                      setLaneThrottle(src.registry, r.spec, v);
                    }}
                  />
                </span>
                <span className="rr-num-slot">{r.state.throttle.toFixed(2)}</span>
              </>
            ) : (
              <span className="text-vj-panel-fg-muted">no throttle</span>
            )}
            {r.spec.id === FREE_PARTICLES_LANE_ID && src.reanchorFree ? (
              <Button
                data-testid="free-reanchor"
                tip="Place the cloud again, 1.5 m in front of the phone (or the free camera without one)"
                onClick={src.reanchorFree}
              >
                re-anchor
              </Button>
            ) : null}
          </div>
          {r.text ? <div className="text-vj-panel-fg-muted pl-8">{r.text}</div> : null}
          {r.error ? (
            <Tooltip text={r.error.first}>
              <div className="text-vj-state-danger-fg pl-8" data-testid={`vfx-error-${r.spec.id}`}>
                {r.error.count} err in {r.error.functionId}: {r.error.first}
              </div>
            </Tooltip>
          ) : null}
        </div>
      ))}
    </div>
  );
}
