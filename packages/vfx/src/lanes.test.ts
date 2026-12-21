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
import { POINT_CLOUD } from './effects/point-cloud';
import { resolveEffect } from './schema';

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
});
