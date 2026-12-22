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
  POST_FULLPASS_FUNCTION_ID,
  POST_GRADE_FUNCTION_ID,
  SCENE_SURFACE_FUNCTION_ID,
  syncVfxModuleFunctions,
  vfxModuleFileOf,
  vfxModuleFunction,
  vfxModuleFunctionId,
} from './app-functions';
// T411: the engine-side apply / loaders (the output window's route)
import {
  applyVfxModuleFunction,
  directRoute,
  loadFieldSource,
  loadLaneSources,
  retiredLaneUpdateFiles,
} from '../../stage3/function-apply';
import { createVfxDocs } from '../../stage3/vfx/vfx-docs';
import { createDocHistory } from '@render-riff/timeline';
import { createFunctionRegistry } from './registry';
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

describe('app editable functions', () => {
  it('registers the stage-1 acceleration first; no lane update functions any more (G2a-2)', () => {
    const apply = vi.fn(async () => outcome('applied'));
    const reg = getFunctionRegistry({ apply, defaultText: () => '// accel' });
    const list = listFunctionRegistry(reg);
    expect(list[0]!.id).toBe(FREE_PARTICLES_FUNCTION_ID);
    expect(functionPath(list[0]!)).toBe('sketches/default/acceleration.glsl');
    expect(list.map((f) => f.id).filter((id) => id.startsWith('vfx.'))).toEqual([]);
    // The registry is a singleton: later calls reuse it.
    expect(getFunctionRegistry()).toBe(reg);
  });

  it('G2a-2: a custom module file is a function of its own (id from the file name)', () => {
    const fn = vfxModuleFunction('pointcloudUpdate.glsl');
    expect(fn.id).toBe('vfxModule.pointcloudUpdate');
    expect(functionPath(fn)).toBe('sketches/vfx/pointcloudUpdate.glsl');
    expect(fn.defaultText()).toContain('void module(inout Particle particle');
    expect(vfxModuleFileOf(fn.id)).toBe('pointcloudUpdate.glsl');
    expect(vfxModuleFileOf('vfx.pointcloud.update')).toBeNull();
    expect(vfxModuleFunctionId('a-b.glsl')).toBe('vfxModule.a-b');
    const reg = createFunctionRegistry();
    expect(
      syncVfxModuleFunctions(reg, ['a.glsl', 'bad name.glsl', 'b.vfx.json', 'a.glsl']),
    ).toEqual(['vfxModule.a']);
    expect(syncVfxModuleFunctions(reg, ['a.glsl'])).toEqual([]);
  });

  it('G3-6: a file synced without a route applies through the route of an earlier sync', async () => {
    const reg = createFunctionRegistry();
    const route = vi.fn(async () => ({ status: 'applied' as const, diagnostics: null }));
    syncVfxModuleFunctions(reg, ['a.glsl'], route);
    syncVfxModuleFunctions(reg, ['fresh.glsl']);
    await findFunctionRegistry(reg, 'vfxModule.fresh')!.apply('x');
    expect(route).toHaveBeenCalledWith('vfxModule.fresh', 'x');
  });

  it('G2a-2: a module apply rebuilds the effects naming the file; an error is on its line', async () => {
    const effect = {
      version: 1,
      id: 'fx',
      update: [{ id: 'm', module: 'mod.glsl' }],
    };
    const compiled: string[] = [];
    const docs = createVfxDocs({
      sketch: {
        load: async (_n: string, f: string) => (f === 'fx.vfx.json' ? JSON.stringify(effect) : ''),
        save: async () => undefined,
        list: async () => [],
      } as never,
      rebuild: async () => [{ lane: 'fx', revision: 1, status: 'applied' as const }],
      loadModules: async (_doc, override) => {
        compiled.push(override?.text ?? '(saved)');
        return override?.text.includes('nope')
          ? { modules: new Map(), errors: ['update.m: mod.glsl:2: unknown identifier nope'] }
          : { modules: new Map(), errors: [] };
      },
      lanesOf: () => ['fx'],
      bindings: () => [],
      log: () => undefined,
    });
    docs.files.set('fx', {
      name: 'fx',
      history: createDocHistory({ doc: effect }),
      problems: [],
      modules: new Map(),
      build: null,
    });
    // not a module id / no documents in this window: not handled here
    expect(await applyVfxModuleFunction('field.fieldUpdate', '', docs)).toBeNull();
    expect(await applyVfxModuleFunction('vfxModule.mod', '', null)).toBeNull();
    const bad = await applyVfxModuleFunction('vfxModule.mod', 'line 1\nnope;\n', docs);
    expect(bad?.status).toBe('compile-failed');
    expect(bad?.diagnostics[0]).toMatchObject({
      path: 'sketches/vfx/mod.glsl',
      message: 'update.m: mod.glsl:2: unknown identifier nope',
      range: { from: 7, to: 12 },
    });
    expect(compiled).toContain('line 1\nnope;\n');
  });

  it("G2a-2: an old project's lane update.glsl is named in a message (not migrated)", async () => {
    const list = vi.fn(async (name: string) => (name === 'vfx-pointcloud' ? ['update.glsl'] : []));
    const msgs = await retiredLaneUpdateFiles({ list } as never);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatch(
      /sketches\/vfx-pointcloud\/update\.glsl no longer runs .*vfx\/<name>\.glsl.*vfx\/pointcloud\.vfx\.json/,
    );
    expect(await retiredLaneUpdateFiles({ list: async () => [] } as never)).toEqual([]);
  });

  it('the stage-1 function applies through the Engine apply controller and reports its outcome', async () => {
    const apply = vi.fn(async () => outcome('compile-failed', 2));
    const fn = freeParticlesFunction(apply, () => '');
    const r = await fn.apply('code');
    expect(apply).toHaveBeenCalledWith('code');
    expect(r).toEqual({ status: 'compile-failed', diagnostics: [{}, {}] });
  });

  it('loadLaneSources reads the effect files only (no lane update.glsl any more, G2a)', async () => {
    const load = vi.fn(async (_n: string, _f?: string, fb?: string) => fb ?? '');
    await loadLaneSources({ load, list: async () => [], functionFiles: async () => ({}) } as never);
    expect(load.mock.calls.filter((c) => c[0] !== 'vfx')).toHaveLength(0);
    expect(load.mock.calls.filter((c) => c[0] === 'vfx').length).toBeGreaterThan(0);
  });

  it('registers the field fieldUpdate after the stage-1 function, on its own file', () => {
    const reg = getFunctionRegistry({ apply: vi.fn(), defaultText: () => '' });
    const ids = listFunctionRegistry(reg).map((f) => f.id);
    expect(ids.indexOf(FIELD_FUNCTION_ID)).toBeGreaterThan(ids.indexOf(FREE_PARTICLES_FUNCTION_ID));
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
        'field.fieldUpdate': 'field/my-field.glsl',
        'post.grade': 'post/look.glsl',
        'scene.surface': 'materials/skin.glsl',
        'post.fullpass': '../escape.glsl', // not loadable: that function keeps its default
      });
      const loadLane = vi.fn(async (_n: string, _f?: string, fb?: string) => fb ?? '');
      await loadLaneSources({
        load: loadLane,
        list: async () => [],
        functionFiles: async () => ({}),
      } as never);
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
      // a Rename sends main what every fixed function uses now (not the SDF maps / VFX modules /
      // free particles: their file is their identity)
      syncVfxModuleFunctions(reg, ['pointcloudUpdate.glsl']);
      expect(fixedFunctionFiles(reg)).toMatchObject({ 'post.grade': 'post/look.glsl' });
      expect(Object.keys(fixedFunctionFiles(reg))).not.toContain(FREE_PARTICLES_FUNCTION_ID);
      expect(Object.keys(fixedFunctionFiles(reg))).not.toContain('vfxModule.pointcloudUpdate');
    } finally {
      setFunctionFiles({});
    }
  });

  it('PB07: an old project (no map) keeps every default path', () => {
    setFunctionFiles({});
    const reg = createAppFunctionRegistry({ apply: vi.fn(), defaultText: () => '' });
    expect(functionPath(findFunctionRegistry(reg, FIELD_FUNCTION_ID)!)).toBe(
      'sketches/field/fieldUpdate.glsl',
    );
  });
});
