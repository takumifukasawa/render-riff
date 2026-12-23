// VI2: the scene paths and values of a VFX override edit: one `set` op, no leftover objects.
import { describe, expect, it } from 'vitest';
import { applySceneOp, type Entity } from '@render-riff/scene';
import { testEntity } from '@render-riff/scene/src/test-builders';
import {
  clearOverrideEdit,
  overrideAt,
  overrideOf,
  overridePath,
  particlesOf,
  THROTTLE_AT,
  writeOverrideEdit,
  type OverrideAt,
  type OverrideValue,
} from './particles-overrides';

const entity = (data: object): Entity =>
  testEntity({
    id: 'p',
    name: 'p',
    parent: null,
    role: 'particles',
    data: { lane: 'fx', ...data },
    components: [],
  });
const R = overrideAt('color.r');
const G = overrideAt('color.g');
const apply = (e: Entity, op: { path: readonly (string | number)[]; value?: unknown }) =>
  particlesOf(
    applySceneOp({ version: 8, entities: [e] }, { op: 'set', id: 'p', ...op }).scene.entities[0],
  )!.data;
const write = (data: object, at: OverrideAt, v: OverrideValue) => {
  const e = entity(data);
  return apply(e, writeOverrideEdit(particlesOf(e)!, [at], [v]));
};
const clear = (data: object, at: OverrideAt) => {
  const e = entity(data);
  return apply(e, clearOverrideEdit(particlesOf(e)!, [at]));
};

describe('VFX override edits', () => {
  it('a write creates the missing objects with the value, and keeps the others', () => {
    expect(write({}, R, 4)).toEqual({ lane: 'fx', params: { color: { r: 4 } } });
    expect(write({ params: { drag: { k: 1 } } }, R, 4)['params']).toEqual({
      drag: { k: 1 },
      color: { r: 4 },
    });
    expect(write({ params: { color: { g: 1 } } }, R, 4)['params']).toEqual({
      color: { g: 1, r: 4 },
    });
    expect(write({}, THROTTLE_AT, 0.5)).toEqual({ lane: 'fx', throttle: 0.5 });
  });

  it('a value whose objects exist is set at its own path', () => {
    const c = particlesOf(entity({ params: { color: { r: 1 } } }))!;
    expect(writeOverrideEdit(c, [R], [4])).toEqual({ path: overridePath(c, R), value: 4 });
    expect(overridePath(c, R)).toEqual(['components', c.id, 'data', 'params', 'color', 'r']);
    expect(overridePath(c, THROTTLE_AT)).toEqual(['components', c.id, 'data', 'throttle']);
  });

  it('a removal takes the objects it empties', () => {
    expect(clear({ params: { color: { r: 4, g: 1 } } }, R)['params']).toEqual({ color: { g: 1 } });
    expect(clear({ params: { color: { r: 4 }, drag: { k: 1 } } }, R)['params']).toEqual({
      drag: { k: 1 },
    });
    expect(clear({ params: { color: { r: 4 } } }, R)).toEqual({ lane: 'fx' });
    expect(clear({ throttle: 1 }, THROTTLE_AT)).toEqual({ lane: 'fx' });
  });

  it('VO1: the three params of a colour are one edit; the module keeps its other overrides', () => {
    const RGB = [R, G, overrideAt('color.b')];
    const writeAll = (data: object) => {
      const e = entity(data);
      return apply(e, writeOverrideEdit(particlesOf(e)!, RGB, [1, 2, 3]))['params'];
    };
    const color = { r: 1, g: 2, b: 3 };
    expect(writeAll({})).toEqual({ color });
    expect(writeAll({ params: { drag: { k: 1 } } })).toEqual({ drag: { k: 1 }, color });
    expect(writeAll({ params: { color: { g: 9, a: 0.5 } } })).toEqual({
      color: { a: 0.5, ...color },
    });
    const clearAll = (data: object) => {
      const e = entity(data);
      return apply(e, clearOverrideEdit(particlesOf(e)!, RGB));
    };
    expect(clearAll({ params: { color } })).toEqual({ lane: 'fx' });
    expect(clearAll({ params: { color: { g: 1 }, drag: { k: 1 } } })['params']).toEqual({
      drag: { k: 1 },
    });
    expect(clearAll({ params: { color: { ...color, a: 0.5 } } })['params']).toEqual({
      color: { a: 0.5 },
    });
  });

  it('overrideOf reads the saved value only', () => {
    const c = particlesOf(entity({ params: { color: { r: 0 } }, throttle: 0.5 }))!;
    expect([overrideOf(c, R), overrideOf(c, G), overrideOf(c, THROTTLE_AT)]).toEqual([
      0,
      undefined,
      0.5,
    ]);
    expect(overrideOf(undefined, R)).toBeUndefined();
  });
});
