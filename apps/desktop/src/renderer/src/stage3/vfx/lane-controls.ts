/**
 * Operator lane controls (the VFX HUD): one spec per lane (the VfxLayer lanes, the field) naming the registry params the control reads / writes. The params are the
 * very ones the MIDI targets drive (`vfx.<lane>.throttle`, `field.enabled`), so whoever wrote
 * last wins and the HUD, which reads the registry, always shows the current value.
 */
import {
  getParam,
  resolveParam,
  setParamAny,
  type ParamRegistry,
  type ParamValue,
} from '@render-riff/params';
import { FREE_PARTICLES_LANE_ID } from '@render-riff/features';
import type { ParamAccess } from '../../param-access/use-param-access';
import { FIELD_FUNCTION_ID, FREE_PARTICLES_FUNCTION_ID } from '../../functions/function-table';

/** Below this the lane counts as off (the lanes' sleep threshold). */
export const LANE_ON_THRESHOLD = 0.01;
export const FIELD_LANE_ID = 'field';

export interface LaneControlSpec {
  id: string;
  /** Global param id of the Throttle (null: the lane has none, e.g. the field). */
  throttle: string | null;
  /** Global param id of a bool on/off (when there is no Throttle). */
  enabled: string | null;
  /**
   * The editable function whose compile errors belong to this lane. null for a VFX lane (G2a-2:
   * its code is the custom module files of its effect, each its own function: `laneFunctionIds`).
   */
  functionId: string | null;
}

/**
 * The rows for these lanes. `freeLane` (the running lane `vfx.free-particles.*` leads to, FU3) has
 * its row under the old name `free-particles`, after the other lanes, with the old param id.
 */
export function laneControlSpecs(
  laneIds: readonly string[],
  freeLane: string | null = null,
): LaneControlSpec[] {
  const free = freeLane !== null && laneIds.includes(freeLane);
  return [
    ...laneIds
      .filter((id) => id !== freeLane)
      .map((id) => ({
        id,
        throttle: `vfx.${id}.throttle`,
        enabled: null,
        functionId: null,
      })),
    ...(free
      ? [
          {
            id: FREE_PARTICLES_LANE_ID,
            throttle: `vfx.${FREE_PARTICLES_LANE_ID}.throttle`,
            enabled: null,
            functionId: FREE_PARTICLES_FUNCTION_ID,
          },
        ]
      : []),
    { id: FIELD_LANE_ID, throttle: null, enabled: 'field.enabled', functionId: FIELD_FUNCTION_ID },
  ];
}

export interface LaneState {
  /** null when the lane has no Throttle. */
  throttle: number | null;
  on: boolean;
}

/** A registry as ParamAccess (setAny clamps to the param's range). */
export function registryAccess(reg: ParamRegistry): ParamAccess {
  return {
    get: (id) => {
      const r = resolveParam(reg, id);
      return r ? (getParam(r.set, r.param) as ParamValue) : undefined;
    },
    set: (id, v) => {
      const r = resolveParam(reg, id);
      if (!r) throw new Error(`lane control: unknown param ${id}`);
      setParamAny(r.set, r.param, v);
    },
  };
}

type Params = ParamRegistry | ParamAccess;
const access = (p: Params): ParamAccess => ('sets' in p ? registryAccess(p) : p);

function read(p: ParamAccess, id: string): ParamValue {
  const v = p.get(id);
  if (v === undefined) throw new Error(`lane control: unknown param ${id}`);
  return v;
}

export function readLane(reg: Params, spec: LaneControlSpec): LaneState {
  const p = access(reg);
  if (spec.throttle) {
    const v = read(p, spec.throttle) as number;
    return { throttle: v, on: v > LANE_ON_THRESHOLD };
  }
  return { throttle: null, on: Boolean(read(p, spec.enabled!)) };
}

/** Set the lane's Throttle (clamped by the param's range). No-op for lanes without one. */
export function setLaneThrottle(reg: Params, spec: LaneControlSpec, v: number): void {
  if (!spec.throttle) return;
  access(reg).set(spec.throttle, Number.isFinite(v) ? v : 0);
}

/**
 * On/off. Off = Throttle 0 (the previous value is kept in `memory`); on = the remembered value,
 * or 1. The field's on/off is its `enabled` bool.
 */
export function toggleLane(
  reg: Params,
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
    access(reg).set(spec.enabled!, !s.on);
  }
  return readLane(reg, spec);
}

/**
 * G1d / G-R2: the functions whose compile errors the lane's HUD row shows: the lane's own (free
 * particles, field), or for an entity's VFX lane the custom module files of the effect it runs
 * (`functions` of its stats: lane id = entity id, so the effect is looked up through the lane,
 * never by the lane id).
 */
export function laneFunctionIds(
  spec: LaneControlSpec,
  lane?: { functions?: readonly string[] } | null,
): readonly string[] {
  return spec.functionId !== null ? [spec.functionId] : (lane?.functions ?? []);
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
