/** Which per-entity overrides fit an effect's live params (the rest is dropped, never thrown). */
import { describe, expect, it } from 'vitest';
import { POINT_CLOUD } from './effects/point-cloud';
import { filterLaneOverrides, type LaneOverrides } from './lane-overrides';
import { resolveEffect, type EffectDef } from './schema';

const effect = resolveEffect(POINT_CLOUD);
const reasons = (o: unknown, e = effect) =>
  Object.fromEntries(
    filterLaneOverrides(e, o as LaneOverrides).dropped.map((d) => [d.id, d.reason]),
  );

describe('filterLaneOverrides', () => {
  it('applies live params of every type and the throttle', () => {
    const r = filterLaneOverrides(effect, {
      throttle: 0.5,
      params: {
        size: { size: 0.01 },
        spawn: { includeNonHuman: true, sampling: 'random', minConfidence: 2 },
      },
    });
    expect(r.dropped).toEqual([]);
    expect(Object.fromEntries(r.applied)).toEqual({
      throttle: 0.5,
      'size.size': 0.01,
      'spawn.includeNonHuman': true,
      'spawn.sampling': 'random',
      'spawn.minConfidence': 2,
    });
    expect(filterLaneOverrides(effect, {}).applied.size).toBe(0);
  });

  it('drops one by one, with a reason: unknown, codegen, wrong type, out of range', () => {
    const o = {
      throttle: 2,
      params: {
        nope: { x: 1 },
        flat: 3,
        size: { size: 11, colour: 1 },
        out: { blend: 'additive', sizeScale: 1 },
        spawn: { includeNonHuman: 1, sampling: 'none', minConfidence: 0.5 },
        life: { min: null },
      },
    };
    expect(reasons(o)).toEqual({
      throttle: '2 is out of range [0, 1]',
      'nope.x': 'effect pointcloud has no module "nope"',
      flat: 'expected {"<param>": value}',
      'size.size': '11 is out of range [0, 10]',
      'size.colour': 'SetSize has no param "colour"',
      'out.blend': expect.stringContaining('compiled into the shader'),
      'spawn.includeNonHuman': 'expected a boolean',
      'spawn.sampling': expect.stringContaining('expected one of'),
      'spawn.minConfidence': 'expected an integer',
      'life.min': 'expected a number',
    });
    const r = filterLaneOverrides(effect, o as unknown as LaneOverrides);
    expect([...r.applied]).toEqual([['out.sizeScale', 1]]);
  });

  it('drops a param the effect file binds ({bind})', () => {
    const def: EffectDef = {
      ...POINT_CLOUD,
      update: [
        ...POINT_CLOUD.update,
        { id: 'drag', module: 'Drag', params: { coefficient: { bind: 'particle.age' } } },
      ],
    };
    expect(reasons({ params: { drag: { coefficient: 1 } } }, resolveEffect(def))).toEqual({
      'drag.coefficient': expect.stringContaining('{bind}'),
    });
  });
});
