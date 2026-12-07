import { describe, expect, it } from 'vitest';
import type { Entity } from '@render-riff/scene';
import {
  effectiveEntityOf,
  isScriptDrivenPath,
  scriptFieldOfPath,
  scriptFieldsOf,
} from './script-overrides';

describe('script overrides (editor side, SA04 / SA04b)', () => {
  const e = {
    entities: [
      { id: 'a', fields: ['transform.t'] },
      { id: 'b', fields: ['actor.data.color'] },
    ],
  };
  it('gives the fields of one entity', () => {
    expect(scriptFieldsOf(e, 'b')).toEqual(['actor.data.color']);
    expect(scriptFieldsOf(e, 'x')).toEqual([]);
    expect(scriptFieldsOf(null, 'a')).toEqual([]);
  });

  const cube: Entity = {
    id: 'a',
    name: 'A',
    parent: null,
    transform: { t: [0, 0.5, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
    actor: { type: 'mesh', sub: 'cube', data: { color: [1, 1, 1] } },
    components: [],
  };

  it('SA04b: the entity with the effective values of its overridden fields', () => {
    const p = { a: { transform: { t: [0, 1.5, 0] as [number, number, number] } } };
    const out = effectiveEntityOf(cube, p);
    expect(out.transform).toEqual({ t: [0, 1.5, 0], r: [0, 0, 0, 1], s: [1, 1, 1] });
    expect(out.actor).toBe(cube.actor);
    expect(cube.transform.t).toEqual([0, 0.5, 0]);
    expect(effectiveEntityOf(cube, { b: p.a })).toBe(cube);
    expect(effectiveEntityOf(cube, null)).toBe(cube);
  });

  it('SA04b: the field a row path edits, and whether a script writes it', () => {
    expect(scriptFieldOfPath(['transform', 't', 1])).toBe('transform.t');
    expect(scriptFieldOfPath(['transform', 'r'])).toBe('transform.r');
    expect(scriptFieldOfPath(['actor', 'data', 'color', 0])).toBe('actor.data.color');
    expect(scriptFieldOfPath(['name'])).toBeNull();
    expect(scriptFieldOfPath(['components', 'c1', 'data', 'speed'])).toBeNull();
    const fields = ['transform.t', 'actor.data.intensity'];
    expect(isScriptDrivenPath(fields, ['transform', 't', 0])).toBe(true);
    expect(isScriptDrivenPath(fields, ['transform', 'r'])).toBe(false);
    expect(isScriptDrivenPath(fields, ['actor', 'data', 'intensity'])).toBe(true);
    expect(isScriptDrivenPath(fields, ['actor', 'data', 'range'])).toBe(false);
    expect(isScriptDrivenPath(undefined, ['transform', 't'])).toBe(false);
  });
});
