// G3-1a: the vfx.get fields the VFX stack panel reads, vfx.undo / vfx.redo and vfx.create from a
// project effect, over the output's effect documents (`stage3/vfx/vfx-docs.ts`).
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { effectTemplate, serializeEffectFile, type EffectDef } from '@render-riff/vfx';
import { loadShaderCompiler, wasmEntryPath } from '@render-riff/shader-compiler-wasm';
import { createVfxDocs, loadVfxDocs } from '../../stage3/vfx/vfx-docs';
import { effectModulesLoader } from '../../stage3/vfx/module-files';
import type { StackModuleInfo } from '../../vfx-stack/model';
import { vfxApply, vfxCreate, vfxGet, vfxRedo, vfxUndo } from './vfx';

const LIFT = `/* rr-module
{ "doc": "Lifts.", "reads": ["particle.velocity"], "writes": ["particle.velocity"],
  "params": { "k": { "type": "float", "default": 1, "doc": "Lift.", "min": 0, "max": 4 } } }
*/
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime, float k) {
    particle.velocity.y += k * deltaTime;
}
`;

function setup(opts: { compile?: boolean; files?: [string, string][] } = {}) {
  const disk = new Map<string, string>([
    ['mine.vfx.json', serializeEffectFile(effectTemplate('mine'))],
    ...(opts.files ?? []),
  ]);
  const load = async (_dir: string, file?: string, fallback?: string) => {
    const t = disk.get(file!) ?? fallback;
    if (t === undefined) throw new Error('ENOENT');
    disk.set(file!, t);
    return t;
  };
  const sc = opts.compile ? loadShaderCompiler(wasmEntryPath) : null;
  let rev = 0;
  const docs = createVfxDocs({
    ...(sc
      ? { loadModules: effectModulesLoader(load, async (id, src) => sc.compileVfxModule(id, src)) }
      : {}),
    sketch: {
      list: async () => [...disk.keys()].sort(),
      load,
      save: async (_dir, text, file) => {
        disk.set(file!, text);
      },
    },
    rebuild: async () => [{ lane: 'a', revision: ++rev, status: 'applied' }],
    lanesOf: () => ['a'],
    bindings: () => [],
    log: () => {},
  });
  return { docs, disk };
}

const setMax = (value: number) => ({
  name: 'mine',
  ops: [{ op: 'set', path: ['initialize', 'life', 'params', 'max'], value }],
});

describe('G3-1a vfx API', () => {
  it('vfx.get: canRedo, the undo / redo labels, the last build, problems and modules always', async () => {
    const { docs } = setup();
    const g0 = await vfxGet(docs, { name: 'mine' });
    expect(g0).toMatchObject({ status: 'ok', canUndo: false, canRedo: false, problems: [] });
    expect(g0.modules).toEqual([]);
    expect(g0.build).toBeUndefined();
    expect(g0.undoLabel).toBeUndefined();
    await vfxApply(docs, { ...setMax(0.5), label: 'Set life max' });
    const g1 = await vfxGet(docs, { name: 'mine' });
    expect(g1).toMatchObject({
      canUndo: true,
      canRedo: false,
      undoLabel: 'Set life max',
      build: { status: 'applied', revision: 1, errors: [] },
    });
    expect(g1.redoLabel).toBeUndefined();
    await vfxUndo(docs, { name: 'mine' });
    expect(await vfxGet(docs, { name: 'mine' })).toMatchObject({
      canUndo: false,
      canRedo: true,
      redoLabel: 'Set life max',
      build: { revision: 2 },
    });
  });

  it('vfx.undo / vfx.redo move the history and answer like an apply; nothing to move is invalid', async () => {
    const { docs, disk } = setup();
    await expect(vfxUndo(docs, { name: 'mine' })).rejects.toMatchObject({
      apiError: { code: 'invalid' },
    });
    await vfxApply(docs, setMax(0.5));
    const after = disk.get('mine.vfx.json');
    const u = await vfxUndo(docs, { name: 'mine' });
    expect(u).toMatchObject({ status: 'applied', revision: 2, errors: [] });
    expect(u).not.toHaveProperty('opCount');
    expect(disk.get('mine.vfx.json')).not.toBe(after);
    expect(await vfxRedo(docs, { name: 'mine' })).toMatchObject({ status: 'applied' });
    expect(disk.get('mine.vfx.json')).toBe(after);
    await expect(vfxRedo(docs, { name: 'mine' })).rejects.toMatchObject({
      apiError: { code: 'invalid' },
    });
    await expect(vfxUndo(docs, {})).rejects.toMatchObject({ apiError: { code: 'invalid' } });
  });

  it('vfx.create copies a project effect (its edits) under the new id; an unknown from is invalid', async () => {
    const { docs, disk } = setup();
    await vfxApply(docs, setMax(0.5));
    const c = await vfxCreate(docs, { name: 'mine2', from: 'mine' });
    const def = c.effect as EffectDef;
    expect(def.id).toBe('mine2');
    expect(def.initialize.find((m) => m.id === 'life')!.params!['max']).toBe(0.5);
    expect(JSON.parse(disk.get('mine2.vfx.json')!)).toEqual(def);
    expect((await vfxGet(docs, { name: 'mine2' })).canUndo).toBe(false);
    await expect(vfxCreate(docs, { name: 'mine3', from: 'nope' })).rejects.toMatchObject({
      apiError: { code: 'invalid', data: { path: ['from'] } },
    });
    // a built-in still works
    expect(
      ((await vfxCreate(docs, { name: 'mine4', from: 'trails' })).effect as EffectDef).id,
    ).toBe('mine4');
  });

  it.skipIf(!existsSync(wasmEntryPath))(
    'vfx.get modules: the custom module files, assignable to the stack panel model; problems with status ok',
    async () => {
      const def = effectTemplate('mine');
      def.update = [{ id: 'lift', module: 'lift.glsl' }, ...def.update];
      const { docs, disk } = setup({
        compile: true,
        files: [
          ['lift.glsl', LIFT],
          ['mine.vfx.json', serializeEffectFile(def)],
        ],
      });
      await loadVfxDocs(docs);
      const g = await vfxGet(docs, { name: 'mine' });
      const mods: readonly StackModuleInfo[] = g.modules;
      expect(mods).toHaveLength(1);
      expect(mods[0]).toMatchObject({
        module: 'lift.glsl',
        stage: 'update',
        doc: 'Lifts.',
        params: [{ name: 'k', type: 'float', min: 0, max: 4 }],
      });
      // the module file breaks: still ok (the last valid version), with the problems
      const { vfxFileChanged } = await import('../../stage3/vfx/vfx-docs');
      const broken = LIFT.replace('k * deltaTime', 'nope');
      disk.set('lift.glsl', broken);
      await vfxFileChanged(docs, 'lift.glsl', broken);
      const g2 = await vfxGet(docs, { name: 'mine' });
      expect(g2.status).toBe('ok');
      expect(g2.problems.join('\n')).toMatch(/lift\.glsl:\d+:/);
      expect(g2.modules.map((m) => m.module)).toEqual(['lift.glsl']);
    },
  );
});

describe('G-R1 F7: vfx.apply takes test ops', () => {
  it('parses test with and without a value', async () => {
    const { parseVfxOps } = await import('./vfx');
    expect(
      parseVfxOps([
        { op: 'test', path: ['update', 'drag'], value: { id: 'drag' } },
        { op: 'test', path: ['update', 'drag', 'params'] },
      ]),
    ).toEqual([
      { op: 'test', path: ['update', 'drag'], value: { id: 'drag' } },
      { op: 'test', path: ['update', 'drag', 'params'] },
    ]);
  });
});

describe('FX-FP: the free particles are a project effect', () => {
  it('vfx.list lists freeParticles before the project has a copy', async () => {
    const { vfxList } = await import('./vfx');
    const { docs } = setup();
    const l = await vfxList(docs);
    expect(l.effects.find((e) => e.name === 'freeParticles')).toMatchObject({ status: 'builtin' });
  });

  it.skipIf(!existsSync(wasmEntryPath))(
    'vfx.get freeParticles copies the effect and its acceleration module into vfx/ (ok, editable)',
    async () => {
      const { FREE_ACCELERATION_MODULE, FREE_PARTICLES_VFX } = await import('@render-riff/vfx');
      const { docs, disk } = setup({ compile: true });
      const g = await vfxGet(docs, { name: 'freeParticles' });
      expect(g.status).toBe('ok');
      expect(g.problems).toEqual([]);
      expect(JSON.parse(disk.get('freeParticles.vfx.json')!)).toEqual(FREE_PARTICLES_VFX);
      expect(disk.get('freeParticlesAcceleration.glsl')).toBe(FREE_ACCELERATION_MODULE);
      // an existing module file is never overwritten
      const { docs: d2, disk: disk2 } = setup({
        compile: true,
        files: [['freeParticlesAcceleration.glsl', FREE_ACCELERATION_MODULE.replace('1.5', '2.5')]],
      });
      expect((await vfxGet(d2, { name: 'freeParticles' })).status).toBe('ok');
      expect(disk2.get('freeParticlesAcceleration.glsl')).toContain('2.5');
      const r = await vfxApply(docs, {
        name: 'freeParticles',
        ops: [{ op: 'set', path: ['initialize', 'spawn', 'params', 'seed'], value: 7 }],
      });
      expect(r.status).toBe('applied');
      expect(JSON.parse(disk.get('freeParticles.vfx.json')!).initialize[0].params.seed).toBe(7);
      expect((await vfxUndo(docs, { name: 'freeParticles' })).status).toBe('applied');
      expect(JSON.parse(disk.get('freeParticles.vfx.json')!).initialize[0].params.seed).toBe(1);
    },
  );
});
