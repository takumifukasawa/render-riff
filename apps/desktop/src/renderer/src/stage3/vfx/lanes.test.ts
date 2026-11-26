import { describe, expect, it } from 'vitest';
import config from './lanes.config.json';
import {
  applyMidiThrottles,
  DEFAULT_LANE_CONFIG,
  effectForLane,
  LaneController,
  parseLaneConfig,
} from './lanes';
import { POINT_CLOUD } from './effects/point-cloud';
import { resolveEffect } from './schema';

const pointCloud = () => new LaneController(0, resolveEffect(POINT_CLOUD));

describe('lane config', () => {
  it('the checked-in config is valid and equals the default (lane 0 throttle = MIDI slot 0)', () => {
    const r = parseLaneConfig(config);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config).toEqual(DEFAULT_LANE_CONFIG);
    expect(DEFAULT_LANE_CONFIG.lanes[0]).toMatchObject({
      effect: 'pointcloud',
      throttleMidiSlot: 0,
    });
  });

  it('rejects unknown effects, bad slots and invalid param overrides', () => {
    const bad = (lanes: unknown[]) => parseLaneConfig({ version: 1, lanes });
    expect(bad([{ effect: 'nope' }]).ok).toBe(false);
    expect(bad([{ effect: 'pointcloud', throttleMidiSlot: 16 }]).ok).toBe(false);
    expect(bad([{ effect: 'pointcloud', params: { spawn: { minConfidence: 9 } } }]).ok).toBe(false);
    expect(bad([{ effect: 'pointcloud', params: { ghost: {} } }]).ok).toBe(false);
    expect(parseLaneConfig({ version: 2, lanes: [] }).ok).toBe(false);
  });

  it('param overrides make the human-only filter configurable', () => {
    const e = effectForLane({
      effect: 'pointcloud',
      throttleMidiSlot: null,
      params: { spawn: { includeNonHuman: true } },
    });
    expect(e.spawn.raw['includeNonHuman']).toBe(true);
    expect(e.spawn.raw['includeHuman']).toBe(true);
    expect(resolveEffect(POINT_CLOUD).spawn.raw['includeNonHuman']).toBe(false);
  });
});

describe('LaneController', () => {
  it('defaults to Throttle 0 and asleep: no dispatch, no draw', () => {
    const l = pointCloud();
    expect(l.throttle).toBe(0);
    expect(l.frame(1 / 60, true)).toEqual({ run: false, spawnRequest: 0 });
  });

  it('PointCloud bursts gridCols x gridRows x Throttle^2 per capture refresh', () => {
    const l = pointCloud();
    l.setThrottle(1);
    expect(l.frame(1 / 60, true)).toEqual({ run: true, spawnRequest: 76_800 });
    expect(l.frame(1 / 60, false)).toEqual({ run: true, spawnRequest: 0 });
    l.setThrottle(0.5);
    expect(l.frame(1 / 60, true).spawnRequest).toBe(19_200);
  });

  it('sleeps after Throttle <= 0.01 for 1 s and wakes on the next raise', () => {
    const l = pointCloud();
    l.setThrottle(1);
    l.frame(0.1, true);
    l.setThrottle(0);
    let t = 0;
    while (t < 0.99) {
      expect(l.frame(0.1, true).run).toBe(true);
      t += 0.1;
    }
    expect(l.frame(0.1, true).run).toBe(false);
    expect(l.sleeping).toBe(true);
    l.setThrottle(0.2);
    expect(l.frame(0.016, false).run).toBe(true);
  });

  it('rate trigger uses round(rate * Throttle^2 * dt) with carry, capped at capacity', () => {
    const def = JSON.parse(JSON.stringify(POINT_CLOUD)) as typeof POINT_CLOUD;
    def.nodes[0]!.params = { ...def.nodes[0]!.params, trigger: 'rate', rate: 500_000 };
    const l = new LaneController(0, resolveEffect(def));
    l.setThrottle(1);
    expect(l.frame(1 / 60, false).spawnRequest).toBe(8333);
    expect(l.frame(1, false).spawnRequest).toBe(98_304);
  });

  it('MIDI drives bound lanes only when their slot changes', () => {
    const lanes = [pointCloud()];
    const slots = new Float32Array(16);
    lanes[0]!.setThrottle(1); // e.g. the dev flag
    const prev = slots.slice();
    slots[3] = 0.7; // another knob
    applyMidiThrottles(slots, lanes, DEFAULT_LANE_CONFIG, prev);
    expect(lanes[0]!.throttle).toBe(1);
    const prev2 = slots.slice();
    slots[0] = 0.25;
    applyMidiThrottles(slots, lanes, DEFAULT_LANE_CONFIG, prev2);
    expect(lanes[0]!.throttle).toBe(0.25);
    applyMidiThrottles(new Float32Array(16), lanes, DEFAULT_LANE_CONFIG);
    expect(lanes[0]!.throttle).toBe(0);
  });
});
