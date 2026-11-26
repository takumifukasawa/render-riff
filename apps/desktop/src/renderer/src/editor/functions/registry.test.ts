import { describe, expect, it, vi } from 'vitest';
import { FunctionRegistry, functionPath, type EditableFunction } from './registry';

const fn = (id: string, sketch = id, file = 'update.glsl'): EditableFunction => ({
  id,
  label: id,
  group: 'g',
  sketch,
  file,
  defaultText: () => `// ${id}`,
  apply: async () => ({ status: 'applied', diagnostics: [] }),
});

describe('FunctionRegistry', () => {
  it('lists in registration order and notifies subscribers when a function appears or goes', () => {
    const r = new FunctionRegistry();
    const seen: string[][] = [];
    r.subscribe(() => seen.push(r.list().map((f) => f.id)));
    const offB = r.register(fn('b'));
    r.register(fn('a'));
    expect(r.list().map((f) => f.id)).toEqual(['b', 'a']);
    offB();
    expect(r.list().map((f) => f.id)).toEqual(['a']);
    expect(seen).toEqual([['b'], ['b', 'a'], ['a']]);
    expect(r.get('a')?.label).toBe('a');
    expect(r.get('b')).toBeUndefined();
  });

  it('rejects duplicate ids and two functions on one file', () => {
    const r = new FunctionRegistry();
    r.register(fn('a', 'sk', 'x.glsl'));
    expect(() => r.register(fn('a', 'other'))).toThrow(/duplicate/);
    expect(() => r.register(fn('b', 'sk', 'x.glsl'))).toThrow(/share sketches\/sk\/x.glsl/);
  });

  it('cycles forward / backward with wrap; an unknown id starts at the first', () => {
    const r = new FunctionRegistry();
    for (const id of ['a', 'b', 'c']) r.register(fn(id));
    expect(r.cycle('a')?.id).toBe('b');
    expect(r.cycle('c')?.id).toBe('a');
    expect(r.cycle('a', -1)?.id).toBe('c');
    expect(r.cycle('zzz')?.id).toBe('a');
    expect(new FunctionRegistry().cycle('a')).toBeUndefined();
  });

  it('a later feature adds its function without touching the registry (appears via subscribe)', () => {
    const r = new FunctionRegistry();
    r.register(fn('free-particles.acceleration', 'default', 'acceleration.glsl'));
    const cb = vi.fn();
    r.subscribe(cb);
    r.register(fn('grid.fieldUpdate', 'grid-3d', 'fieldUpdate.glsl'));
    expect(cb).toHaveBeenCalledTimes(1);
    expect(r.list().map((f) => functionPath(f))).toEqual([
      'sketches/default/acceleration.glsl',
      'sketches/grid-3d/fieldUpdate.glsl',
    ]);
  });
});
