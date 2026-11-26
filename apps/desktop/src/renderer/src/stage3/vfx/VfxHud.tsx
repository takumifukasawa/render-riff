// Operator-layer HUD for the VFX lanes: per lane an on/off toggle and a Throttle slider (the same
// registry params the MIDI targets drive: last writer wins, the HUD shows the current value),
// awake/asleep, alive count, lane GPU ms (timestamp-query; "cpu" = fallback encode time), update
// revision, and which function has compile errors (also when another is open in the editor).
// Polls at 4 Hz. Present in release builds (an operator control, not a dev tool).
import { useEffect, useRef, useState } from 'react';
import type { ParamRegistry } from '@render-riff/params';
import { FREE_PARTICLES_LANE_ID, type FreeParticlesStats } from '@render-riff/vfx';
import type { VfxLaneStats } from './vfx-layer';
import {
  functionErrors,
  FIELD_LANE_ID,
  laneControlSpecs,
  readLane,
  setLaneThrottle,
  toggleLane,
  type FunctionError,
  type LaneControlSpec,
  type LaneState,
} from './lane-controls';

export interface VfxHudSources {
  /** The VfxLayer's lanes. */
  stats: () => VfxLaneStats[];
  /** Free-particles lane (draw + sleep + GPU ms). */
  free: () => FreeParticlesStats;
  /** Place the free-particles cloud again, 1.5 m in front of the phone / free camera. */
  reanchorFree?: () => void;
  /** The registry the MIDI targets drive. */
  registry: ParamRegistry;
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
    ` · ${ms(r.ms, r.timing)} · upd r${r.updateRevision ?? '-'}` +
    (r.error ? ` · ${r.error}` : '')
  );
}

export function freeText(s: FreeParticlesStats): string {
  return `${s.sleeping ? 'asleep (sim paused)' : 'awake'} · drawn ${s.drawn}/${s.count} · ${ms(s.ms, s.timing)}`;
}

export function collectRows(src: VfxHudSources): Row[] {
  const lanes = src.stats();
  const specs = laneControlSpecs(lanes.map((l) => l.id));
  const errs = functionErrors(
    specs.map((s) => s.functionId),
    src.diagnostics,
  );
  const free = src.free();
  return specs.map((spec) => {
    const state = readLane(src.registry, spec);
    const lane = lanes.find((l) => l.id === spec.id);
    // The field's own line lives in the bottom-left status panel (T316): its row keeps the toggle.
    const text = lane ? laneText(lane) : spec.id === FIELD_LANE_ID ? '' : freeText(free);
    return { spec, state, text, error: errs.get(spec.functionId) ?? null };
  });
}

export function VfxHud({ src }: { src: VfxHudSources }) {
  const [rows, setRows] = useState<Row[]>(() => collectRows(src));
  const memory = useRef(new Map<string, number>());
  const refresh = () => setRows(collectRows(src));
  useEffect(() => {
    const id = setInterval(() => setRows(collectRows(src)), 250);
    return () => clearInterval(id);
  }, [src]);
  return (
    <div
      data-layer="operator"
      data-testid="vfx-hud"
      className="absolute right-2 bottom-2 z-20 max-w-[30rem] rounded bg-black/75 px-2 py-1 font-mono text-[11px] text-neutral-200"
    >
      {rows.map((r) => (
        <div key={r.spec.id} data-testid={`vfx-row-${r.spec.id}`} className="mb-0.5">
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid={`lane-toggle-${r.spec.id}`}
              aria-pressed={r.state.on}
              title={`${r.spec.id}: ${r.state.on ? 'on (click: off)' : 'off (click: on)'}`}
              className={`w-7 rounded px-1 text-center ${r.state.on ? 'bg-emerald-600 text-white' : 'bg-neutral-700 text-neutral-300'}`}
              onClick={() => {
                toggleLane(src.registry, r.spec, memory.current);
                refresh();
              }}
            >
              {r.state.on ? 'on' : 'off'}
            </button>
            <span className="w-28 truncate">{r.spec.id}</span>
            {r.state.throttle !== null ? (
              <>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={r.state.throttle}
                  data-testid={`lane-throttle-${r.spec.id}`}
                  aria-label={`${r.spec.id} throttle`}
                  className="h-3 w-24"
                  onChange={(e) => {
                    setLaneThrottle(src.registry, r.spec, Number(e.currentTarget.value));
                    refresh();
                  }}
                />
                <span className="w-8 text-right">{r.state.throttle.toFixed(2)}</span>
              </>
            ) : (
              <span className="text-neutral-500">no throttle</span>
            )}
            {r.spec.id === FREE_PARTICLES_LANE_ID && src.reanchorFree ? (
              <button
                type="button"
                data-testid="free-reanchor"
                title="Place the cloud again, 1.5 m in front of the phone (or the free camera without one)"
                className="rounded bg-neutral-700 px-1 text-neutral-200 hover:bg-neutral-600"
                onClick={src.reanchorFree}
              >
                re-anchor
              </button>
            ) : null}
          </div>
          {r.text ? <div className="pl-8 text-neutral-400">{r.text}</div> : null}
          {r.error ? (
            <div
              className="pl-8 text-red-400"
              data-testid={`vfx-error-${r.spec.id}`}
              title={r.error.first}
            >
              {r.error.count} err in {r.spec.functionId}: {r.error.first}
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}
