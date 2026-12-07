// SB03: the pure part of a project component's prop rows.
import { componentList } from '@render-riff/scene';
import { describe, expect, it } from 'vitest';
import { cubeEntity } from '../scene/scene-tree';
import { clampProp, colorOfHex, hexOfColor, numberStepOf, refOptions } from './prop-values';

describe('prop values', () => {
  it('colour <-> hex (clamped)', () => {
    expect(hexOfColor([1, 0.5, 0])).toBe('#ff8000');
    expect(hexOfColor([2, -1, Number.NaN])).toBe('#ff0000');
    expect(colorOfHex('#ff8000')).toEqual([1, 0.502, 0]);
  });

  it('number range and step', () => {
    expect(clampProp({ min: 0, max: 10 }, 12)).toBe(10);
    expect(clampProp({ min: 0 }, -1)).toBe(0);
    expect(clampProp({}, -1)).toBe(-1);
    expect(numberStepOf({ step: 0.5 })).toBe(0.5);
    expect(numberStepOf({ min: 0, max: 10 })).toBe(0.05);
    expect(numberStepOf({})).toBe(0.01);
  });

  it('ref picker: entities, or the entities having that component', () => {
    const a = cubeEntity('a', 'A', null);
    const b = { ...cubeEntity('b', 'B', null), components: componentList(['spin', {}]) };
    const c = cubeEntity('c', 'C', null);
    const all = [a, b, c];
    expect(refOptions({ target: { kind: 'entity' } }, all, 'a').map((e) => e.id)).toEqual([
      'b',
      'c',
    ]);
    expect(
      refOptions({ target: { kind: 'component', type: 'spin' } }, all, 'b').map((e) => e.id),
    ).toEqual(['b']);
  });
});
