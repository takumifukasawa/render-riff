/**
 * Operator lane controls (the VFX HUD): one spec per lane (the VfxLayer lanes, the free-particles
 * lane, the field) naming the registry params the control reads / writes. The params are the
 * very ones the MIDI targets drive (`vfx.<lane>.throttle`, `field.enabled`), so whoever wrote
 * last wins and the HUD, which reads the registry, always shows the current value.
 */
import type { ParamRegistry } from '@render-riff/params';
import { FREE_PARTICLES_LANE_ID } from '@render-riff/vfx';
import {
  FIELD_FUNCTION_ID,
  FREE_PARTICLES_FUNCTION_ID,
  laneFunctionId,
} from '../../editor/functions/app-functions';

/** Below this the lane counts as off (the lanes' sleep threshold). */
export const LANE_ON_THRESHOLD = 0.01;
export const FIELD_LANE_ID = 'field';

export interface LaneControlSpec {
  id: string;
  /** Global param id of the Throttle (null: the lane has none, e.g. the field). */
  throttle: string | null;
  /** Global param id of a bool on/off (when there is no Throttle). */
  enabled: string | null;
  /** The editable function whose compile errors belong to this lane. */
  functionId: string;
}

export function laneControlSpecs(laneIds: readonly string[]): LaneControlSpec[] {
  return [
    ...laneIds.map((id) => ({
      id,
      throttle: `vfx.${id}.throttle`,
      enabled: null,
      functionId: laneFunctionId(id),
    })),
    {
      id: FREE_PARTICLES_LANE_ID,
      throttle: `vfx.${FREE_PARTICLES_LANE_ID}.throttle`,
      enabled: null,
      functionId: FREE_PARTICLES_FUNCTION_ID,
    },
    { id: FIELD_LANE_ID, throttle: null, enabled: 'field.enabled', functionId: FIELD_FUNCTION_ID },
  ];
}

export interface LaneState {
  /** null when the lane has no Throttle. */
  throttle: number | null;
  on: boolean;
}

function resolve(reg: ParamRegistry, id: string) {
  const r = reg.resolve(id);
  if (!r) throw new Error(`lane control: unknown param ${id}`);
  return r;
}

export function readLane(reg: ParamRegistry, spec: LaneControlSpec): LaneState {
  if (spec.throttle) {
    const r = resolve(reg, spec.throttle);
    const v = r.set.get(r.param) as number;
    return { throttle: v, on: v > LANE_ON_THRESHOLD };
  }
  const r = resolve(reg, spec.enabled!);
  return { throttle: null, on: Boolean(r.set.get(r.param)) };
}

/** Set the lane's Throttle (clamped by the param's range). No-op for lanes without one. */
export function setLaneThrottle(reg: ParamRegistry, spec: LaneControlSpec, v: number): void {
  if (!spec.throttle) return;
  const r = resolve(reg, spec.throttle);
  r.set.setAny(r.param, Number.isFinite(v) ? v : 0);
}

/**
 * On/off. Off = Throttle 0 (the previous value is kept in `memory`); on = the remembered value,
 * or 1. The field's on/off is its `enabled` bool.
 */
export function toggleLane(
  reg: ParamRegistry,
  spec: LaneControlSpec,
  memory: Map<string, number>,
): LaneState {
  const s = readLane(reg, spec);
  if (spec.throttle) {
    if (s.on) {
      memory.set(spec.id, s.throttle!);
      setLaneThrottle(reg, spec, 0);
    } else {
      const m = memory.get(spec.id);
      setLaneThrottle(reg, spec, m !== undefined && m > LANE_ON_THRESHOLD ? m : 1);
    }
  } else {
    const r = resolve(reg, spec.enabled!);
    r.set.setAny(r.param, !s.on);
  }
  return readLane(reg, spec);
}

export interface FunctionError {
  functionId: string;
  count: number;
  first: string;
}

/** Functions with compile errors, from the per-function diagnostics (not only the open one). */
export function functionErrors(
  ids: readonly string[],
  diagnostics: (functionId: string) => readonly { message: string }[],
): Map<string, FunctionError> {
  const out = new Map<string, FunctionError>();
  for (const id of ids) {
    const list = diagnostics(id);
    if (list.length > 0)
      out.set(id, { functionId: id, count: list.length, first: list[0]!.message });
  }
  return out;
}
