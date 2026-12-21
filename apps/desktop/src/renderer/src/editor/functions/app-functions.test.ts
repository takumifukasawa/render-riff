import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApplyOutcome } from '../../live/apply-controller';
import { resetActiveVfxLayer } from '../../stage3/vfx/active-layer';
import { resetActiveField, setActiveFieldPass } from '../../stage3/field/active-field';
import type { AppFieldPass } from '../../stage3/field/field';

// The pass is plain data driven by free functions; the seam only needs `source` / `applyUpdate`,
// so the two functions are faked over a stub object.
type FakeFieldPass = {
  source: () => string;
  applyUpdate: (glsl: string) => Promise<unknown>;
};
vi.mock('@render-riff/field', async (importActual) => {
  const actual = await importActual<typeof import('@render-riff/field')>();
  const isFake = (p: unknown): p is Parameters<typeof actual.sourceFieldPass>[0] & FakeFieldPass =>
    typeof (p as FakeFieldPass).applyUpdate === 'function';
  return {
    ...actual,
    sourceFieldPass: (p: Parameters<typeof actual.sourceFieldPass>[0]) =>
      isFake(p) ? p.source() : actual.sourceFieldPass(p),
    applyUpdateFieldPass: (p: Parameters<typeof actual.applyUpdateFieldPass>[0], glsl: string) =>
      isFake(p) ? p.applyUpdate(glsl) : actual.applyUpdateFieldPass(p, glsl),
  };
});
import {
  createAppFunctionRegistry,
  fixedFunctionFiles,
  setFunctionFiles,
  FIELD_FUNCTION_ID,
  FREE_PARTICLES_FUNCTION_ID,
  fieldFunction,
  freeParticlesFunction,
  getFunctionRegistry,
  laneFunction,
  laneFunctions,
  POST_FULLPASS_FUNCTION_ID,
  POST_GRADE_FUNCTION_ID,
  SCENE_SURFACE_FUNCTION_ID,
} from './app-functions';
// T411: the engine-side apply / loaders (the output window's route)
import { directRoute, loadFieldSource, loadLaneSources } from '../../stage3/function-apply';
import { functionPath, listFunctionRegistry, findFunctionRegistry } from './registry';

afterEach(() => {
  resetActiveVfxLayer();
  resetActiveField();
});

const outcome = (status: string, n = 0): ApplyOutcome =>
  ({
    revision: 1,
    status,
    diagnostics: status === 'applied' ? [] : Array.from({ length: n }, () => ({})),
  }) as unknown as ApplyOutcome;

const LANE_ID_FOR_TEST = 'vfx.pointcloud.update';

describe('app editable functions', () => {
  it('registers the stage-1 acceleration first, then one update per configured lane', () => {
    const apply = vi.fn(async () => outcome('applied'));
    const reg = getFunctionRegistry({ apply, defaultText: () => '// accel' });
    const list = listFunctionRegistry(reg);
    expect(list[0]!.id).toBe(FREE_PARTICLES_FUNCTION_ID);
    expect(functionPath(list[0]!)).toBe('sketches/default/acceleration.glsl');
    expect(list.map((f) => f.id)).toContain('vfx.pointcloud.update');
    const pc = findFunctionRegistry(reg, 'vfx.pointcloud.update')!;
    expect(functionPath(pc)).toBe('sketches/vfx-pointcloud/update.glsl');
    expect(pc.defaultText()).toContain('vec3 update(vec3 position');
    // The registry is a singleton: later calls reuse it.
    expect(getFunctionRegistry()).toBe(reg);
  });

  it('the stage-1 function applies through the Engine apply controller and reports its outcome', async () => {
    const apply = vi.fn(async () => outcome('compile-failed', 2));
    const fn = freeParticlesFunction(apply, () => '');
    const r = await fn.apply('code');
    expect(apply).toHaveBeenCalledWith('code');
    expect(r).toEqual({ status: 'compile-failed', diagnostics: [{}, {}] });
  });

  it('G2a: a lane update function no longer runs: its apply says where the code goes', async () => {
    const fn = laneFunction('pointcloud', 'Point cloud', '// d', directRoute);
    const r = await fn.apply('// v1');
    expect(r.status).toBe('compile-failed');
    expect(r.diagnostics![0]!.message).toMatch(
      /vfx\.pointcloud\.update no longer runs .*custom module/,
    );
  });

  it('loadLaneSources reads the effect files only (no lane update.glsl any more, G2a)', async () => {
    const load = vi.fn(async (_n: string, _f?: string, fb?: string) => fb ?? '');
    await loadLaneSources({ load, functionFiles: async () => ({}) } as never);
    const cfg = laneFunctions();
    expect(load.mock.calls.filter((c) => c[0] !== 'vfx')).toHaveLength(0);
    expect(load.mock.calls.filter((c) => c[0] === 'vfx')).toHaveLength(cfg.length);
  });

  it('registers the field fieldUpdate after the lanes, on its own file', () => {
    const reg = getFunctionRegistry({ apply: vi.fn(), defaultText: () => '' });
    const ids = listFunctionRegistry(reg).map((f) => f.id);
    expect(ids.indexOf(FIELD_FUNCTION_ID)).toBeGreaterThan(ids.indexOf(LANE_ID_FOR_TEST));
    // T409: the post chain's two functions follow the field
    // T414: the scene meshes' surface() slot after the post functions
    expect(ids.slice(-3)).toEqual([
      POST_GRADE_FUNCTION_ID,
      POST_FULLPASS_FUNCTION_ID,
      SCENE_SURFACE_FUNCTION_ID,
    ]);
    expect(functionPath(findFunctionRegistry(reg, SCENE_SURFACE_FUNCTION_ID)!)).toBe(
      'sketches/materials/surface.glsl',
    );
    const fn = findFunctionRegistry(reg, FIELD_FUNCTION_ID)!;
    expect(functionPath(fn)).toBe('sketches/field/fieldUpdate.glsl');
    expect(fn.defaultText()).toContain('float fieldUpdate(float density');
  });

  it('the field function is queued without a pass and applies through the running pass', async () => {
    const fn = fieldFunction('// d', directRoute);
    expect(await fn.apply('// v1')).toEqual({ status: 'queued', diagnostics: null });
    let src = '';
    const applyUpdate = vi.fn(async (g: string) => {
      src = g;
      return outcome('compile-failed', 1);
    });
    setActiveFieldPass({ source: () => src, applyUpdate } as unknown as AppFieldPass);
    expect(applyUpdate).toHaveBeenCalledWith('// v1');
    expect(await fn.apply('// v2')).toEqual({ status: 'compile-failed', diagnostics: [{}] });
  });

  it('loadFieldSource reads the file with the built-in as fallback', async () => {
    const load = vi.fn(async (_n: string, _f?: string, fb?: string) => `${fb ?? ''}\n// mine`);
    await loadFieldSource({ load } as never);
    expect(load.mock.calls[0]!.slice(0, 2)).toEqual(['field', 'fieldUpdate.glsl']);
  });

  it("PB07 (Q130): the project's function file map decides each fixed function's file; default without it", async () => {
    try {
      setFunctionFiles({
        'vfx.pointcloud.update': 'vfx-pointcloud/mine.glsl',
        'field.fieldUpdate': 'field/my-field.glsl',
        'post.grade': 'post/look.glsl',
        'scene.surface': 'materials/skin.glsl',
        'post.fullpass': '../escape.glsl', // not loadable: that function keeps its default
      });
      expect(functionPath(laneFunctions()[0]!)).toBe('sketches/vfx-pointcloud/mine.glsl');
      const loadLane = vi.fn(async (_n: string, _f?: string, fb?: string) => fb ?? '');
      await loadLaneSources({ load: loadLane, functionFiles: async () => ({}) } as never);
      // the loader asks main for the map itself (the output window has no other way); G2a: the
      // lane update files are not read any more
      expect(loadLane.mock.calls.filter((c) => c[0] !== 'vfx')).toEqual([]);
      const load = vi.fn(async (_n: string, _f?: string, fb?: string) => fb ?? '');
      await loadFieldSource({
        load,
        functionFiles: async () => ({ 'field.fieldUpdate': 'field/my-field.glsl' }),
      } as never);
      expect(load.mock.calls[0]!.slice(0, 2)).toEqual(['field', 'my-field.glsl']);
      // the editor's registry (created once) uses the map set before it was built
      setFunctionFiles({
        'post.grade': 'post/look.glsl',
        'scene.surface': 'materials/skin.glsl',
        'post.fullpass': '../escape.glsl',
      });
      const reg = createAppFunctionRegistry({ apply: vi.fn(), defaultText: () => '' });
      const at = (id: string) => functionPath(findFunctionRegistry(reg, id)!);
      expect(at(POST_GRADE_FUNCTION_ID)).toBe('sketches/post/look.glsl');
      expect(at(SCENE_SURFACE_FUNCTION_ID)).toBe('sketches/materials/skin.glsl');
      expect(at(POST_FULLPASS_FUNCTION_ID)).toBe('sketches/post/fullpass.glsl');
      expect(at(LANE_ID_FOR_TEST)).toBe('sketches/vfx-pointcloud/update.glsl');
      // a Rename sends main what every fixed function uses now (not the SDF maps / free particles)
      expect(fixedFunctionFiles(reg)).toMatchObject({
        'post.grade': 'post/look.glsl',
        'vfx.pointcloud.update': 'vfx-pointcloud/update.glsl',
      });
      expect(Object.keys(fixedFunctionFiles(reg))).not.toContain(FREE_PARTICLES_FUNCTION_ID);
    } finally {
      setFunctionFiles({});
    }
  });

  it('PB07: an old project (no map) keeps every default path', () => {
    setFunctionFiles({});
    expect(functionPath(laneFunctions()[0]!)).toBe('sketches/vfx-pointcloud/update.glsl');
  });
});
