import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LANE_CONFIG,
  effectForLane,
  parseLaneConfig,
  createLaneController,
  throttleLaneController,
  frameLaneController,
  setThrottleLaneController,
  sleepingLaneController,
  burstLaneController,
} from './lanes';
import { readFileSync } from 'node:fs';
import { BUILTIN_EFFECTS } from './effects';
import { POINT_CLOUD } from './effects/point-cloud';
import { resolveEffect, type EffectDef, type EffectDefV1 } from './schema';
import {
  burstCount,
  createRateAccumulator,
  createSleepTimer,
  nextRateAccumulator,
  resetRateAccumulator,
  updateSleepTimer,
} from './spawn';

const pointCloud = () => createLaneController(0, resolveEffect(POINT_CLOUD));

describe('lane config', () => {
  it('the default config is valid: lane 0 = PointCloud', () => {
    const r = parseLaneConfig(DEFAULT_LANE_CONFIG);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config).toEqual(DEFAULT_LANE_CONFIG);
    expect(DEFAULT_LANE_CONFIG.lanes[0]).toEqual({ effect: 'pointcloud', params: {} });
  });

  it('rejects unknown effects, duplicate lanes, MIDI fields and invalid param overrides', () => {
    const bad = (lanes: unknown[]) => parseLaneConfig({ version: 2, lanes });
    expect(bad([{ effect: 'nope' }]).ok).toBe(false);
    expect(bad([{ effect: 'pointcloud' }, { effect: 'pointcloud' }]).ok).toBe(false);
    expect(bad([{ effect: 'pointcloud', throttleMidiSlot: 0 }]).ok).toBe(false);
    expect(bad([{ effect: 'pointcloud', params: { spawn: { minConfidence: 9 } } }]).ok).toBe(false);
    expect(bad([{ effect: 'pointcloud', params: { ghost: {} } }]).ok).toBe(false);
    expect(bad([{ effect: 'pointcloud' }])).toEqual({
      ok: true,
      config: { version: 2, lanes: [{ effect: 'pointcloud', params: {} }] },
    });
    const v1 = parseLaneConfig({ version: 1, lanes: [] });
    expect(v1.ok).toBe(false);
    if (!v1.ok) expect(v1.errors[0]).toMatch(/vfx\.pointcloud\.throttle/);
  });

  it('param overrides make the human-only filter configurable', () => {
    const e = effectForLane({ effect: 'pointcloud', params: { spawn: { includeNonHuman: true } } });
    expect(e.initialize[0]!.raw['includeNonHuman']).toBe(true);
    expect(e.initialize[0]!.raw['includeHuman']).toBe(true);
    expect(resolveEffect(POINT_CLOUD).initialize[0]!.raw['includeNonHuman']).toBe(false);
  });
});

describe('LaneController', () => {
  it('SC04b: a burst adds n to the next step only, wakes a sleeping lane, ignores the throttle', () => {
    const l = pointCloud();
    expect(sleepingLaneController(l)).toBe(true);
    burstLaneController(l, 30);
    burstLaneController(l, 12);
    expect(frameLaneController(l, 1 / 60, false)).toEqual({ run: true, spawnRequest: 42 });
    expect(frameLaneController(l, 1 / 60, false)).toEqual({ run: true, spawnRequest: 0 });
    // on top of this step's own spawning
    setThrottleLaneController(l, 1);
    burstLaneController(l, 5);
    expect(frameLaneController(l, 1 / 60, true).spawnRequest).toBe(76_800 + 5);
  });

  it('SC04b: a burst stays awake 1 s at Throttle 0, then sleeps; capped by the capacity', () => {
    const l = pointCloud();
    burstLaneController(l, 1);
    let t = 0;
    while (t < 0.99) {
      expect(frameLaneController(l, 0.1, false).run).toBe(true);
      t += 0.1;
    }
    expect(frameLaneController(l, 0.1, false).run).toBe(false);
    burstLaneController(l, 1e9);
    expect(frameLaneController(l, 0.1, false).spawnRequest).toBe(l.effect.def.capacity);
  });

  it('SC04b: burst ignores non-positive and non-finite counts', () => {
    const l = pointCloud();
    burstLaneController(l, 0);
    burstLaneController(l, -3);
    burstLaneController(l, Number.NaN);
    expect(frameLaneController(l, 1 / 60, false)).toEqual({ run: false, spawnRequest: 0 });
  });

  it('defaults to Throttle 0 and asleep: no dispatch, no draw', () => {
    const l = pointCloud();
    expect(throttleLaneController(l)).toBe(0);
    expect(frameLaneController(l, 1 / 60, true)).toEqual({ run: false, spawnRequest: 0 });
  });

  it('PointCloud bursts gridCols x gridRows x Throttle^2 per capture refresh', () => {
    const l = pointCloud();
    setThrottleLaneController(l, 1);
    expect(frameLaneController(l, 1 / 60, true)).toEqual({ run: true, spawnRequest: 76_800 });
    expect(frameLaneController(l, 1 / 60, false)).toEqual({ run: true, spawnRequest: 0 });
    setThrottleLaneController(l, 0.5);
    expect(frameLaneController(l, 1 / 60, true).spawnRequest).toBe(19_200);
  });

  it('sleeps after Throttle <= 0.01 for 1 s and wakes on the next raise', () => {
    const l = pointCloud();
    setThrottleLaneController(l, 1);
    frameLaneController(l, 0.1, true);
    setThrottleLaneController(l, 0);
    let t = 0;
    while (t < 0.99) {
      expect(frameLaneController(l, 0.1, true).run).toBe(true);
      t += 0.1;
    }
    expect(frameLaneController(l, 0.1, true).run).toBe(false);
    expect(sleepingLaneController(l)).toBe(true);
    setThrottleLaneController(l, 0.2);
    expect(frameLaneController(l, 0.016, false).run).toBe(true);
  });

  it('rate trigger uses round(rate * Throttle^2 * dt) with carry, capped at capacity', () => {
    const def = JSON.parse(JSON.stringify(POINT_CLOUD)) as typeof POINT_CLOUD;
    def.emitter[0]!.params = { trigger: 'rate', rate: 500_000 };
    const l = createLaneController(0, resolveEffect(def));
    setThrottleLaneController(l, 1);
    expect(frameLaneController(l, 1 / 60, false).spawnRequest).toBe(8333);
    expect(frameLaneController(l, 1, false).spawnRequest).toBe(98_304);
  });

  it('G0b: the SpawnRate emitter requests what the pre-G0b frameLaneController did (v1 SpawnFromDepth)', () => {
    const v1 = JSON.parse(
      readFileSync(`${__dirname}/__fixtures__/g0b-before/effects-v1.json`, 'utf8'),
    ) as EffectDefV1[];
    // frameLaneController at fc62e93 (no burst), reading the v1 SpawnFromDepth params.
    const SPAWN_V1_DEFAULTS = {
      trigger: 'captureBurst',
      rate: 10000,
      burstCount: 0,
      gridCols: 320,
      gridRows: 240,
    };
    const reference = (def: EffectDefV1) => {
      const s = {
        ...SPAWN_V1_DEFAULTS,
        ...def.nodes.find((n) => n.block === 'SpawnFromDepth')!.params,
      };
      const sleep = createSleepTimer(true);
      const rate = createRateAccumulator();
      return (throttle: number, dt: number, refreshed: boolean): number => {
        if (updateSleepTimer(sleep, throttle, dt)) {
          resetRateAccumulator(rate);
          return 0;
        }
        const cap = def.capacity;
        if (s.trigger === 'rate')
          return nextRateAccumulator(rate, Number(s.rate), throttle, dt, cap);
        if (!refreshed) return 0;
        const base =
          Number(s.burstCount) > 0 ? Number(s.burstCount) : Number(s.gridCols) * Number(s.gridRows);
        return Math.min(burstCount(base, throttle, cap), cap);
      };
    };
    const variants = (d: EffectDefV1): EffectDefV1[] => {
      const out = [d];
      for (const patch of <Record<string, string | number>[]>[
        { trigger: 'captureBurst' },
        { trigger: 'captureBurst', burstCount: 777 },
        { trigger: 'rate', rate: 123_456 },
      ]) {
        const c = JSON.parse(JSON.stringify(d)) as EffectDefV1;
        const n = c.nodes.find((x) => x.block === 'SpawnFromDepth')!;
        n.params = { ...n.params, ...patch };
        out.push(c);
      }
      return out;
    };
    const throttles = [0, 0.3, 1, 0.75, 0, 0, 0.05, 1];
    for (const base of v1) {
      expect(BUILTIN_EFFECTS.has(base.id)).toBe(true);
      for (const def of variants(base)) {
        const ref = reference(def);
        const l = createLaneController(0, resolveEffect(def)); // v1 converted
        const got: number[] = [];
        const want: number[] = [];
        for (let f = 0; f < 240; f++) {
          const th = throttles[Math.floor(f / 30)]!;
          const dt = f % 7 === 0 ? 1 / 30 : 1 / 60;
          const refreshed = f % 4 === 0;
          setThrottleLaneController(l, th);
          got.push(frameLaneController(l, dt, refreshed).spawnRequest);
          want.push(ref(th, dt, refreshed));
        }
        expect(got, `${def.id} ${JSON.stringify(def.nodes[0]!.params)}`).toEqual(want);
        expect(want.some((n) => n > 0)).toBe(true);
      }
    }
    // the v2 built-ins resolve to the same emitter as the converted v1 definitions
    for (const base of v1) {
      const a = resolveEffect(base);
      const b = resolveEffect(BUILTIN_EFFECTS.get(base.id)! as EffectDef);
      expect(b.emitter.raw).toEqual(a.emitter.raw);
      expect(b.initialize[0]!.raw).toEqual(a.initialize[0]!.raw);
    }
  });
});
