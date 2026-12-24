import { describe, expect, it } from 'vitest';
import { DEFAULT_SURFACE_GLSL, slotOfFunctionId } from '@render-riff/features';
import { functionRenameProblem } from '../../../../shared/project-rename-refs';
import {
  followRenamedFunctions,
  materialFileApplies,
  materialFunction,
  syncMaterialFunctions,
} from './app-functions';
import { createFunctionRegistry, listFunctionRegistry } from './registry';
import {
  createFunctionSessions,
  editedFunctionSessions,
  loadedFunctionSessions,
  selectFunctionSessions,
  textFunctionSessions,
} from './sessions';

describe('material functions (M2c)', () => {
  it('a function edits materials/<file>, from the identity surface()', () => {
    const f = materialFunction('stripes.glsl');
    expect([f.id, f.sketch, f.file, f.label]).toEqual([
      'material.stripes',
      'materials',
      'stripes.glsl',
      'Material · stripes',
    ]);
    expect(f.defaultText()).toBe(DEFAULT_SURFACE_GLSL);
    expect(slotOfFunctionId(f.id)).toBe('surface');
  });

  it('files are registered once, bad names skipped, applied through the route', async () => {
    const r = createFunctionRegistry();
    const calls: string[] = [];
    const route = async (id: string) => {
      calls.push(id);
      return { status: 'applied', diagnostics: [] };
    };
    expect(syncMaterialFunctions(r, ['a.glsl', 'x/b.glsl', 'c.material.json'], route)).toEqual([
      'material.a',
    ]);
    expect(syncMaterialFunctions(r, ['a.glsl'], route)).toEqual([]);
    await listFunctionRegistry(r)[0]!.apply('text');
    expect(calls).toEqual(['material.a']);
  });

  it('a saved file is applied, a loaded one only when the output could not read it', () => {
    const d = (stage: 'Host' | 'Parse') => [{ path: 'p', stage, message: 'm', range: null }];
    expect(materialFileApplies('save', 'material.a', [])).toBe(true);
    expect(materialFileApplies('save', 'post.grade', [])).toBe(false);
    expect(materialFileApplies('load', 'material.a', [])).toBe(false);
    expect(materialFileApplies('load', 'material.a', d('Parse'))).toBe(false);
    expect(materialFileApplies('load', 'material.a', d('Host'))).toBe(true);
  });

  it('a renamed file: its function, text and place follow; a name that cannot load is refused', () => {
    const r = createFunctionRegistry();
    syncMaterialFunctions(r, ['a.glsl']);
    const s = createFunctionSessions('material.a');
    loadedFunctionSessions(s, 'material.a', 'disk');
    editedFunctionSessions(s, 'material.a', 'mine');
    selectFunctionSessions(s, 'material.a');
    const fns = listFunctionRegistry(r);
    const item = { from: 'materials/a.glsl', to: 'materials/b.glsl' };
    expect(functionRenameProblem(item, fns)).toBeNull();
    expect(functionRenameProblem({ from: 'materials', to: 'mats' }, fns)).toMatch(/materials\//);
    expect(followRenamedFunctions(r, s, item).map((f) => f.id)).toEqual(['material.b']);
    expect(listFunctionRegistry(r).map((f) => f.file)).toEqual(['b.glsl']);
    expect(textFunctionSessions(s, 'material.b')).toBe('mine');
    expect(s.activeId).toBe('material.b');
  });
});
