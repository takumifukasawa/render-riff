/**
 * Lanes (pure part): which effects are resident, their Throttle (0..1, MIDI-bound via
 * lanes.config.json), the sleep rule and the per-frame spawn request. The GPU side
 * (gpu/lane-gpu.ts) only executes what `LaneController.frame()` decides.
 *
 * Config (`lanes.config.json`, version 1):
 *   { "version": 1, "lanes": [ { "effect": "<effect id>", "throttleMidiSlot": 0 | null,
 *                                "params": { "<node id>": { "<param>": value } } } ] }
 * `params` overrides node params of the built-in effect (e.g. `{"spawn": {"includeNonHuman":
 * true}}`); the result is validated like any effect. Default: lane 0 = PointCloud, Throttle on
 * MIDI slot 0. Every lane starts at Throttle 0 (off, asleep).
 */
import { POINT_CLOUD } from './effects/point-cloud';
import { resolveEffect, type EffectDef, type ParamValue, type ResolvedEffect } from './schema';
import { burstCount, clamp01, RateAccumulator, SleepTimer } from './spawn';

export const BUILTIN_EFFECTS: ReadonlyMap<string, EffectDef> = new Map([
  [POINT_CLOUD.id, POINT_CLOUD],
]);

export interface LaneConfigEntry {
  effect: string;
  throttleMidiSlot: number | null;
  params: Record<string, Record<string, ParamValue>>;
}

export interface LaneConfig {
  version: 1;
  lanes: LaneConfigEntry[];
}

export const DEFAULT_LANE_CONFIG: LaneConfig = {
  version: 1,
  lanes: [{ effect: 'pointcloud', throttleMidiSlot: 0, params: {} }],
};

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Validate a lane config; unknown effects, bad slots or invalid param overrides are errors. */
export function parseLaneConfig(
  v: unknown,
  effects: ReadonlyMap<string, EffectDef> = BUILTIN_EFFECTS,
): { ok: true; config: LaneConfig } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(v) || v['version'] !== 1 || !Array.isArray(v['lanes']))
    return { ok: false, errors: ['lane config: expected { version: 1, lanes: [...] }'] };
  const lanes: LaneConfigEntry[] = [];
  v['lanes'].forEach((l: unknown, i) => {
    const where = `lanes[${i}]`;
    if (!isObj(l)) return errors.push(`${where}: expected an object`);
    const effect = l['effect'];
    if (typeof effect !== 'string' || !effects.has(effect))
      return errors.push(`${where}.effect: unknown effect ${JSON.stringify(effect)}`);
    const slot = l['throttleMidiSlot'] ?? null;
    if (
      slot !== null &&
      (typeof slot !== 'number' || !Number.isInteger(slot) || slot < 0 || slot > 15)
    )
      return errors.push(`${where}.throttleMidiSlot: expected 0..15 or null`);
    const params = l['params'] ?? {};
    if (!isObj(params) || !Object.values(params).every(isObj))
      return errors.push(`${where}.params: expected { node: { param: value } }`);
    const entry: LaneConfigEntry = {
      effect,
      throttleMidiSlot: slot as number | null,
      params: params as LaneConfigEntry['params'],
    };
    try {
      effectForLane(entry, effects);
    } catch (e) {
      return errors.push(`${where}: ${e instanceof Error ? e.message : String(e)}`);
    }
    lanes.push(entry);
  });
  return errors.length > 0 ? { ok: false, errors } : { ok: true, config: { version: 1, lanes } };
}

/** The lane's effect with the config's param overrides applied (validated). */
export function effectForLane(
  entry: LaneConfigEntry,
  effects: ReadonlyMap<string, EffectDef> = BUILTIN_EFFECTS,
): ResolvedEffect {
  const base = effects.get(entry.effect);
  if (!base) throw new Error(`unknown effect ${entry.effect}`);
  for (const id of Object.keys(entry.params))
    if (!base.nodes.some((n) => n.id === id)) throw new Error(`no node "${id}" in ${base.id}`);
  const def: EffectDef = {
    ...base,
    nodes: base.nodes.map((n) => ({
      ...n,
      params: { ...(n.params ?? {}), ...(entry.params[n.id] ?? {}) },
    })),
  };
  return resolveEffect(def);
}

export interface LaneFrame {
  /** false = sleeping: no dispatch, no draw. */
  run: boolean;
  spawnRequest: number;
}

/** One lane's CPU-side state machine. */
export class LaneController {
  private throttleValue = 0;
  private readonly sleep = new SleepTimer(true);
  private readonly rate = new RateAccumulator();

  constructor(
    readonly index: number,
    readonly effect: ResolvedEffect,
  ) {}

  get id(): string {
    return this.effect.def.id;
  }

  get throttle(): number {
    return this.throttleValue;
  }

  setThrottle(v: number): void {
    this.throttleValue = clamp01(Number.isFinite(v) ? v : 0);
  }

  get sleeping(): boolean {
    return this.sleep.sleeping;
  }

  /** Advance by dt; `captureRefreshed` = a new depth frame went live since the last frame. */
  frame(dt: number, captureRefreshed: boolean): LaneFrame {
    if (this.sleep.update(this.throttleValue, dt)) {
      this.rate.reset();
      return { run: false, spawnRequest: 0 };
    }
    const cap = this.effect.def.capacity;
    const s = this.effect.spawn.raw;
    let n = 0;
    if (s['trigger'] === 'rate') {
      n = this.rate.next(Number(s['rate'] ?? 0), this.throttleValue, dt, cap);
    } else if (captureRefreshed) {
      const base =
        Number(s['burstCount'] ?? 0) > 0
          ? Number(s['burstCount'])
          : Number(s['gridCols'] ?? 0) * Number(s['gridRows'] ?? 0);
      n = burstCount(base, this.throttleValue, cap);
    }
    return { run: true, spawnRequest: n };
  }
}

/**
 * Apply MIDI slot values to the lanes bound in the config. With `prev` (the previous slot
 * values), a lane only follows its slot when that slot changed, so a throttle set elsewhere
 * (dev flag, API) is kept until its knob moves.
 */
export function applyMidiThrottles(
  slots: ArrayLike<number>,
  lanes: readonly LaneController[],
  config: LaneConfig,
  prev?: ArrayLike<number>,
): void {
  config.lanes.forEach((entry, i) => {
    const lane = lanes[i];
    const k = entry.throttleMidiSlot;
    if (!lane || k === null) return;
    if (prev && prev[k] === slots[k]) return;
    lane.setThrottle(slots[k] ?? 0);
  });
}
