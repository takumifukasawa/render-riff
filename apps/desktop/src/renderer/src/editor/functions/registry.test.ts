import { describe, expect, it, vi } from 'vitest';
import {
  functionPath,
  type EditableFunction,
  createFunctionRegistry,
  subscribeFunctionRegistry,
  listFunctionRegistry,
  registerFunctionRegistry,
  findFunctionRegistry,
  cycleFunctionRegistry,
} from './registry';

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
    const r = createFunctionRegistry();
    const seen: string[][] = [];
    subscribeFunctionRegistry(r, () => seen.push(listFunctionRegistry(r).map((f) => f.id)));
    const offB = registerFunctionRegistry(r, fn('b'));
    registerFunctionRegistry(r, fn('a'));
    expect(listFunctionRegistry(r).map((f) => f.id)).toEqual(['b', 'a']);
    offB();
    expect(listFunctionRegistry(r).map((f) => f.id)).toEqual(['a']);
    expect(seen).toEqual([['b'], ['b', 'a'], ['a']]);
    expect(findFunctionRegistry(r, 'a')?.label).toBe('a');
    expect(findFunctionRegistry(r, 'b')).toBeUndefined();
  });

  it('rejects duplicate ids and two functions on one file', () => {
    const r = createFunctionRegistry();
    registerFunctionRegistry(r, fn('a', 'sk', 'x.glsl'));
    expect(() => registerFunctionRegistry(r, fn('a', 'other'))).toThrow(/duplicate/);
    expect(() => registerFunctionRegistry(r, fn('b', 'sk', 'x.glsl'))).toThrow(
      /share sketches\/sk\/x.glsl/,
    );
  });

  it('cycles forward / backward with wrap; an unknown id starts at the first', () => {
    const r = createFunctionRegistry();
    for (const id of ['a', 'b', 'c']) registerFunctionRegistry(r, fn(id));
    expect(cycleFunctionRegistry(r, 'a')?.id).toBe('b');
    expect(cycleFunctionRegistry(r, 'c')?.id).toBe('a');
    expect(cycleFunctionRegistry(r, 'a', -1)?.id).toBe('c');
    expect(cycleFunctionRegistry(r, 'zzz')?.id).toBe('a');
    expect(cycleFunctionRegistry(createFunctionRegistry(), 'a')).toBeUndefined();
  });

  it('a later feature adds its function without touching the registry (appears via subscribe)', () => {
    const r = createFunctionRegistry();
    registerFunctionRegistry(r, fn('free-particles.acceleration', 'default', 'acceleration.glsl'));
    const cb = vi.fn();
    subscribeFunctionRegistry(r, cb);
    registerFunctionRegistry(r, fn('grid.fieldUpdate', 'grid-3d', 'fieldUpdate.glsl'));
    expect(cb).toHaveBeenCalledTimes(1);
    expect(listFunctionRegistry(r).map((f) => functionPath(f))).toEqual([
      'sketches/default/acceleration.glsl',
      'sketches/grid-3d/fieldUpdate.glsl',
    ]);
  });
});
