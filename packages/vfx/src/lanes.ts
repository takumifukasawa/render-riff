import type { CustomModules } from './custom-module';
/**
 * Lanes (pure part): which effects are resident, their Throttle (0..1), the sleep rule and the
 * per-frame spawn request. The GPU side (gpu/lane-gpu.ts) only executes what
 * `LaneController.frame()` decides.
 *
 * Config (the app's `shared/lanes.config.json`, version 2; schema + structural parse in
 * `@render-riff/features` lanes.ts):
 *   { "version": 2, "lanes": [ { "effect": "<effect id>",
 *                                "params": { "<module id>": { "<param>": value } } } ] }
 * `params` overrides module params of the built-in effect (e.g. `{"spawn": {"includeNonHuman":
 * true}}`, `{"spawnRate": {"rate": 5000}}`); the result is validated like any effect. Default: one lane per built-in effect in registry order (effects/index.ts: PointCloud, Voxels, Trails). Every lane
 * starts at Throttle 0 (off, asleep). MIDI is not part of the lane config any more (version 1 had
 * `throttleMidiSlot`): a lane's Throttle is the param `vfx.<effect>.throttle` (lane-params.ts),
 * bound to a control slot by the host's slot -> param id targets.
 */
import {
  FREE_PARTICLES_EFFECT_ID,
  LANE_CONFIG_VERSION,
  parseLaneConfig as parseLaneConfigShape,
  type LaneConfig,
  type LaneConfigEntry,
} from '@render-riff/features';
import { BUILTIN_EFFECTS, BUILTIN_EFFECT_LIST } from './effects';
import { VFX_STAGES } from './blocks';
import {
  positionSource,
  resolveEffect,
  type EffectDef,
  type EffectModule,
  type ResolvedEffect,
} from './schema';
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

export type { LaneConfig } from '@render-riff/features';

export const DEFAULT_LANE_CONFIG: LaneConfig = {
  version: LANE_CONFIG_VERSION,
  lanes: [...BUILTIN_EFFECT_LIST.map((e) => ({ effect: e.id, params: {} }))],
};

/**
 * Validate a lane config: the catalogue's structural parse (`@render-riff/features`) with these
 * effects, plus every param override validated against the effect's blocks (`effectForLane`).
 */
export function parseLaneConfig(
  v: unknown,
  effects: ReadonlyMap<string, EffectDef> = BUILTIN_EFFECTS,
): { ok: true; config: LaneConfig } | { ok: false; errors: string[] } {
  return parseLaneConfigShape(v, { effects, checkEntry: (entry) => effectForLane(entry, effects) });
}

/** The lane's effect with the config's param overrides applied (validated). */
export function effectForLane(
  entry: LaneConfigEntry,
  effects: ReadonlyMap<string, EffectDef> = BUILTIN_EFFECTS,
  modules: CustomModules = new Map(),
): ResolvedEffect {
  const base = effects.get(entry.effect);
  if (!base) throw new Error(`unknown effect ${entry.effect}`);
  const all = VFX_STAGES.flatMap((s) => base[s]);
  for (const id of Object.keys(entry.params))
    if (!all.some((n) => n.id === id)) throw new Error(`no module "${id}" in ${base.id}`);
  const override = (n: EffectModule): EffectModule => ({
    ...n,
    params: { ...(n.params ?? {}), ...(entry.params[n.id] ?? {}) },
  });
  const def: EffectDef = {
    ...base,
    emitter: base.emitter.map(override),
    initialize: base.initialize.map(override),
    update: base.update.map(override),
    render: base.render.map(override),
  };
  return resolveEffect(def, modules);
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
  /** G1d: the lane id (the scene entity that runs it; default the effect id). */
  readonly id: string;
  /** Replaced when a rebuilt lane swaps in (G1a `rebuildLaneVfxLayer`); the id stays. */
  effect: ResolvedEffect;
  /** SC04b: particles requested by `burstLaneController` for the next step (on top of its own). */
  burst: number;
};

export function createLaneController(
  index: number,
  effect: ResolvedEffect,
  id: string = effect.def.id,
): LaneController {
  const self: LaneController = {
    id,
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
  return self.id;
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
 * (lanes spawn from it). Non-positive / non-finite n: nothing. FU1: a `freeParticles` lane that
 * fills its pool ignores bursts (`frameLaneController`): its pool is always full.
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
  const fills = self.effect.emitter.block.id === 'FillToCapacity';
  const burst = fills && self.effect.def.id === FREE_PARTICLES_EFFECT_ID ? 0 : self.burst;
  self.burst = 0;
  if (burst > 0) self.sleep.low = 0; // a burst wakes the lane
  if (updateSleepTimer(self.sleep, self.throttleValue, dt)) {
    resetRateAccumulator(self.rate);
    return { run: false, spawnRequest: 0 };
  }
  const cap = self.effect.def.capacity;
  // G2c: FillToCapacity asks for every slot; the GPU caps it by the free ones (blocks-free.ts).
  if (fills) return { run: true, spawnRequest: cap };
  const s = self.effect.emitter.raw; // SpawnRate
  let n = 0;
  if (s['trigger'] === 'rate') {
    n = nextRateAccumulator(self.rate, Number(s['rate'] ?? 0), self.throttleValue, dt, cap);
  } else if (captureRefreshed) {
    // burstCount 0 = the position source's grid (PositionFromDepth gridCols x gridRows)
    const g = positionSource(self.effect).raw;
    const base =
      Number(s['burstCount'] ?? 0) > 0
        ? Number(s['burstCount'])
        : Number(g['gridCols'] ?? 0) * Number(g['gridRows'] ?? 0);
    n = burstCount(base, self.throttleValue, cap);
  }
  return { run: true, spawnRequest: Math.min(n + burst, cap) };
}
