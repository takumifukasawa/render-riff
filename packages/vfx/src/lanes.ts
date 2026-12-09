/**
 * Lanes (pure part): which effects are resident, their Throttle (0..1), the sleep rule and the
 * per-frame spawn request. The GPU side (gpu/lane-gpu.ts) only executes what
 * `LaneController.frame()` decides.
 *
 * Config (the app's `lanes.config.json`, version 2):
 *   { "version": 2, "lanes": [ { "effect": "<effect id>",
 *                                "params": { "<node id>": { "<param>": value } } } ] }
 * `params` overrides node params of the built-in effect (e.g. `{"spawn": {"includeNonHuman":
 * true}}`); the result is validated like any effect. Default: one lane per built-in effect in registry order (effects/index.ts: PointCloud, Voxels, Trails). Every lane
 * starts at Throttle 0 (off, asleep). MIDI is not part of the lane config any more (version 1 had
 * `throttleMidiSlot`): a lane's Throttle is the param `vfx.<effect>.throttle` (lane-params.ts),
 * bound to a control slot by the host's slot -> param id targets.
 */
import { BUILTIN_EFFECTS, BUILTIN_EFFECT_LIST } from './effects';
import { resolveEffect, type EffectDef, type ParamValue, type ResolvedEffect } from './schema';
import {
  burstCount,
  clamp01,
  RateAccumulator,
  SleepTimer,
  createRateAccumulator,
  resetRateAccumulator,
  nextRateAccumulator,
  createSleepTimer,
  sleepingSleepTimer,
  updateSleepTimer,
} from './spawn';

export interface LaneConfigEntry {
  effect: string;
  params: Record<string, Record<string, ParamValue>>;
}

export const LANE_CONFIG_VERSION = 2;

export interface LaneConfig {
  version: typeof LANE_CONFIG_VERSION;
  lanes: LaneConfigEntry[];
}

export const DEFAULT_LANE_CONFIG: LaneConfig = {
  version: LANE_CONFIG_VERSION,
  lanes: [...BUILTIN_EFFECT_LIST.map((e) => ({ effect: e.id, params: {} }))],
};

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Validate a lane config; unknown effects, bad slots or invalid param overrides are errors. */
export function parseLaneConfig(
  v: unknown,
  effects: ReadonlyMap<string, EffectDef> = BUILTIN_EFFECTS,
): { ok: true; config: LaneConfig } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (isObj(v) && v['version'] === 1)
    return {
      ok: false,
      errors: [
        'lane config: version 1 is retired (throttleMidiSlot moved to the MIDI slot -> param targets, e.g. "vfx.pointcloud.throttle"); use { version: 2, lanes: [{ effect, params }] }',
      ],
    };
  if (!isObj(v) || v['version'] !== LANE_CONFIG_VERSION || !Array.isArray(v['lanes']))
    return { ok: false, errors: ['lane config: expected { version: 2, lanes: [...] }'] };
  const ids = new Set<string>();
  const lanes: LaneConfigEntry[] = [];
  v['lanes'].forEach((l: unknown, i) => {
    const where = `lanes[${i}]`;
    if (!isObj(l)) return errors.push(`${where}: expected an object`);
    const effect = l['effect'];
    if (typeof effect !== 'string' || !effects.has(effect))
      return errors.push(`${where}.effect: unknown effect ${JSON.stringify(effect)}`);
    if ('throttleMidiSlot' in l)
      return errors.push(`${where}.throttleMidiSlot: moved to the MIDI slot -> param targets`);
    if (ids.has(effect))
      return errors.push(`${where}.effect: ${effect} is already a lane (lane ids are effect ids)`);
    ids.add(effect);
    const params = l['params'] ?? {};
    if (!isObj(params) || !Object.values(params).every(isObj))
      return errors.push(`${where}.params: expected { node: { param: value } }`);
    const entry: LaneConfigEntry = { effect, params: params as LaneConfigEntry['params'] };
    try {
      effectForLane(entry, effects);
    } catch (e) {
      return errors.push(`${where}: ${e instanceof Error ? e.message : String(e)}`);
    }
    lanes.push(entry);
  });
  return errors.length > 0
    ? { ok: false, errors }
    : { ok: true, config: { version: LANE_CONFIG_VERSION, lanes } };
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
export type LaneController = {
  throttleValue: number;
  readonly sleep: SleepTimer;
  readonly rate: RateAccumulator;
  readonly index: number;
  readonly effect: ResolvedEffect;
  /** SC04b: particles requested by `burstLaneController` for the next step (on top of its own). */
  burst: number;
};

export function createLaneController(index: number, effect: ResolvedEffect): LaneController {
  const self: LaneController = {
    throttleValue: 0,
    sleep: createSleepTimer(true),
    rate: createRateAccumulator(),
    index,
    effect,
    burst: 0,
  };
  return self;
}

export function idLaneController(self: LaneController): string {
  return self.effect.def.id;
}

export function throttleLaneController(self: LaneController): number {
  return self.throttleValue;
}

export function setThrottleLaneController(self: LaneController, v: number): void {
  self.throttleValue = clamp01(Number.isFinite(v) ? v : 0);
}

export function sleepingLaneController(self: LaneController): boolean {
  return sleepingSleepTimer(self.sleep);
}

/**
 * SC04b (`burst(vfx, n)` of `render-riff/vfx`): n more particles on the lane's next step, whatever
 * its Throttle (an explicit count, as Unity's `ParticleSystem.Emit`). A sleeping lane wakes: it
 * stays awake at least `SLEEP_AFTER_S` after the burst's step, then sleeps again at Throttle 0
 * (its particles stop drawing then). Requests add up until that step and are capped by the
 * capacity; the GPU caps them again by the free slots, and spawns nothing without a live capture
 * (lanes spawn from it). Non-positive / non-finite n: nothing.
 */
export function burstLaneController(self: LaneController, n: number): void {
  if (!(n > 0) || !Number.isFinite(n)) return;
  self.burst = Math.min(self.burst + Math.floor(n), self.effect.def.capacity);
}

/** Advance by dt; `captureRefreshed` = a new depth frame went live since the last frame. */
export function frameLaneController(
  self: LaneController,
  dt: number,
  captureRefreshed: boolean,
): LaneFrame {
  const burst = self.burst;
  self.burst = 0;
  if (burst > 0) self.sleep.low = 0; // a burst wakes the lane
  if (updateSleepTimer(self.sleep, self.throttleValue, dt)) {
    resetRateAccumulator(self.rate);
    return { run: false, spawnRequest: 0 };
  }
  const cap = self.effect.def.capacity;
  const s = self.effect.spawn.raw;
  let n = 0;
  if (s['trigger'] === 'rate') {
    n = nextRateAccumulator(self.rate, Number(s['rate'] ?? 0), self.throttleValue, dt, cap);
  } else if (captureRefreshed) {
    const base =
      Number(s['burstCount'] ?? 0) > 0
        ? Number(s['burstCount'])
        : Number(s['gridCols'] ?? 0) * Number(s['gridRows'] ?? 0);
    n = burstCount(base, self.throttleValue, cap);
  }
  return { run: true, spawnRequest: Math.min(n + burst, cap) };
}
