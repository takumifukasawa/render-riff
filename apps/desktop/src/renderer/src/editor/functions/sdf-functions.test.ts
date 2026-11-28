import { describe, expect, it } from 'vitest';
import { DEFAULT_SDF_MAP_GLSL } from '@render-riff/render-graph/standard';
import {
  sdfMapFileOf,
  sdfMapFunction,
  sdfMapFunctionId,
  syncSdfMapFunctions,
} from './app-functions';
import { createFunctionRegistry, listFunctionRegistry } from './registry';

describe('SDF map functions (T416)', () => {
  it('one id per map file, and back', () => {
    expect(sdfMapFunctionId('sphere.glsl')).toBe('sdf.sphere');
    expect(sdfMapFileOf('sdf.sphere')).toBe('sphere.glsl');
    expect(sdfMapFileOf('sdf.my-blob_2')).toBe('my-blob_2.glsl');
    for (const bad of ['scene.surface', 'sdf.', 'sdf.a/b', 'sdf.../x', 'sdfx.sphere'])
      expect(sdfMapFileOf(bad), bad).toBeNull();
  });

  it('a function edits sketches/sdf/<file> from the default sphere', () => {
    const f = sdfMapFunction('blob.glsl');
    expect([f.id, f.sketch, f.file, f.group]).toEqual(['sdf.blob', 'sdf', 'blob.glsl', 'SDF']);
    expect(f.defaultText()).toBe(DEFAULT_SDF_MAP_GLSL);
  });

  it('the scene files are registered once, bad names skipped, routes kept', async () => {
    const r = createFunctionRegistry();
    const calls: string[] = [];
    const route = async (id: string) => {
      calls.push(id);
      return { status: 'applied', diagnostics: [] };
    };
    expect(syncSdfMapFunctions(r, ['sphere.glsl', 'bad/x.glsl', 'blob.glsl'], route)).toEqual([
      'sdf.sphere',
      'sdf.blob',
    ]);
    expect(syncSdfMapFunctions(r, ['sphere.glsl'], route)).toEqual([]);
    expect(listFunctionRegistry(r).map((f) => f.id)).toEqual(['sdf.sphere', 'sdf.blob']);
    await listFunctionRegistry(r)[1]!.apply('float map(vec3 p) { return 0.0; }');
    expect(calls).toEqual(['sdf.blob']);
  });
});
