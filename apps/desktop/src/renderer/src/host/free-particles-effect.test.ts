// FX-FP: a document change of `freeParticles` rebuilds the Engine's lane through the stage-1
// apply (the running acceleration text on the new definition); a failed build keeps the old one.
import { existsSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { loadShaderCompiler, wasmEntryPath } from '@render-riff/shader-compiler-wasm';
import {
  DEFAULT_FREE_ACCELERATION,
  FREE_ACCELERATION_MODULE,
  FREE_PARTICLES_VFX,
  addLaneVfxLayer,
  createVfxLayer,
  generateLaneShaders,
  resolveEffect,
  type EffectDef,
} from '@render-riff/vfx';
import {
  effectDefForLane,
  effectModulesForLane,
  resetActiveVfxLayer,
  seedLaneEffect,
  setActiveVfxLayer,
} from '../stage3/vfx/active-layer';
import { loadEffectFile } from '../stage3/vfx/lane-effects';
import { freeLaneRun, setFreeLaneRun } from './free-particles-source';
import {
  createFreeEffect,
  freeEffectLanes,
  rebuildActiveFreeEffect,
  rebuildFreeEffect,
  setFreeEffectRebuilder,
  type FreeApplyOutcome,
} from './free-particles-effect';

const edited: EffectDef = {
  ...structuredClone(FREE_PARTICLES_VFX),
  initialize: [{ id: 'spawn', module: 'FreeSpawn', params: { seed: 7 } }],
};

describe('FX-FP free-particles effect -> Engine lane', () => {
  it('applies the running acceleration text on the new definition', async () => {
    const fe = createFreeEffect();
    const seen: [string, EffectDef][] = [];
    const r = await rebuildFreeEffect(fe, edited, new Map(), {
      text: () => 'vec3 acceleration(vec3 p, vec3 v, float t) { return -p; }',
      apply: async (text): Promise<FreeApplyOutcome> => {
        seen.push([text, fe.def]);
        return { revision: 4, status: 'applied', diagnostics: [] };
      },
    });
    expect(r).toEqual([{ lane: 'free-particles', revision: 4, status: 'applied' }]);
    expect(seen).toEqual([['vec3 acceleration(vec3 p, vec3 v, float t) { return -p; }', edited]]);
    expect(fe.def).toBe(edited);
  });

  it('nothing applied yet: the built-in default acceleration', async () => {
    const fe = createFreeEffect();
    let got = '';
    await rebuildFreeEffect(fe, edited, new Map(), {
      text: () => null,
      apply: async (text) => {
        got = text;
        return { revision: 1, status: 'applied', diagnostics: [] };
      },
    });
    expect(got).toBe(DEFAULT_FREE_ACCELERATION);
  });

  it('a failed build answers failed with the messages and keeps the previous definition', async () => {
    const fe = createFreeEffect();
    const r = await rebuildFreeEffect(fe, edited, new Map(), {
      text: () => 'x',
      apply: async () => ({
        revision: 2,
        status: 'gpu-failed',
        diagnostics: [{ message: 'post: 3:1 nope' }],
      }),
    });
    expect(r).toEqual([
      { lane: 'free-particles', revision: 2, status: 'failed', errors: ['post: 3:1 nope'] },
    ]);
    expect(fe.def).toBe(FREE_PARTICLES_VFX);
    const thrown = await rebuildFreeEffect(fe, edited, new Map(), {
      text: () => 'x',
      apply: async () => {
        throw new Error('boom');
      },
    });
    expect(thrown[0]!.status).toBe('failed');
    expect(fe.def).toBe(FREE_PARTICLES_VFX);
  });

  it('VX1c: a WebGPU error inside a module file names the file and the line', async () => {
    const fe = createFreeEffect();
    const run = freeLaneRun();
    const kernel = generateLaneShaders(resolveEffect(run.def, run.modules)).post;
    const line = kernel.split('\n').findIndex((l) => l.includes('fn vm_acceleration_acceleration'));
    expect(line).toBeGreaterThan(0);
    const wgsl = { text: kernel, position: { line: line + 1, column: 1 } };
    const r = await rebuildFreeEffect(fe, edited, run.modules, {
      text: () => null,
      apply: async () => ({
        revision: 2,
        status: 'gpu-failed',
        diagnostics: [{ message: 'nope', wgsl }],
      }),
    });
    expect(r[0]).toMatchObject({
      errors: [expect.stringMatching(/^freeParticlesAcceleration\.glsl:\d+: nope$/)],
    });
  });

  it('the page rebuilder: no Engine apply = no lane, nothing rebuilt', async () => {
    setFreeEffectRebuilder(null);
    expect(freeEffectLanes()).toEqual([]);
    expect(await rebuildActiveFreeEffect(edited)).toEqual([]);
    setFreeEffectRebuilder(async () => [
      { lane: 'free-particles', revision: 1, status: 'applied' },
    ]);
    expect(freeEffectLanes()).toEqual(['free-particles']);
    expect(await rebuildActiveFreeEffect(edited)).toHaveLength(1);
    setFreeEffectRebuilder(null);
  });

  it('FU2: with stage-3 lanes of the effect, they are the lanes', () => {
    setFreeEffectRebuilder(async () => []);
    const { def, modules } = freeLaneRun();
    setActiveVfxLayer(createVfxLayer({ instances: [{ id: 'dust', def, modules }] }));
    expect(freeEffectLanes()).toEqual(['dust']);
    setActiveVfxLayer(null);
    expect(freeEffectLanes()).toEqual(['free-particles']);
    setFreeEffectRebuilder(null);
  });
});

describe('FU2: what a freeParticles lane starts from', () => {
  afterEach(() => {
    setFreeLaneRun(null);
    resetActiveVfxLayer();
  });

  it('nothing applied: the shipped effect with the module compiled at build time', () => {
    expect(effectDefForLane('freeParticles')).toBe(FREE_PARTICLES_VFX);
    const m = effectModulesForLane('freeParticles').get('acceleration')!;
    expect(m.source).toBe(FREE_ACCELERATION_MODULE);
    expect(m.compiled.ok).toBe(true);
    const layer = createVfxLayer({ instances: [] });
    addLaneVfxLayer(layer, {
      id: 'f1',
      def: effectDefForLane('freeParticles')!,
      modules: effectModulesForLane('freeParticles'),
    });
    expect(layer.lanes).toHaveLength(1);
  });

  it('the project file is never read or taken for it', async () => {
    const run = { def: edited, modules: freeLaneRun().modules };
    setFreeLaneRun(run);
    seedLaneEffect('freeParticles', FREE_PARTICLES_VFX, new Map());
    expect(effectDefForLane('freeParticles')).toBe(edited);
    expect(effectModulesForLane('freeParticles')).toBe(run.modules);
    let reads = 0;
    const seeded = await loadEffectFile(
      async () => {
        reads++;
        return '';
      },
      'freeParticles',
      seedLaneEffect,
    );
    expect([seeded, reads]).toEqual([false, 0]);
  });
});

describe('FX-FP start: the project copy of freeParticles', () => {
  const docsWith = async (files: Map<string, string>, compile = false) => {
    const { createVfxDocs } = await import('../stage3/vfx/vfx-docs');
    const { effectModulesLoader } = await import('../stage3/vfx/module-files');
    const sc = compile ? loadShaderCompiler(wasmEntryPath) : null;
    const load = async (_d: string, file?: string, fallback?: string) => {
      const t = files.get(file!) ?? fallback;
      if (t === undefined) throw new Error('ENOENT');
      files.set(file!, t);
      return t;
    };
    return createVfxDocs({
      sketch: {
        list: async () => [...files.keys()].sort(),
        load,
        save: async (_d, text, file) => void files.set(file!, text),
        replace: async (_d, file, text, expected) => {
          const current = files.get(file) ?? null;
          if (current !== expected) return { ok: false, current };
          files.set(file, text);
          return { ok: true };
        },
      },
      ...(sc
        ? {
            loadModules: effectModulesLoader(load, async (id, src) => sc.compileVfxModule(id, src)),
          }
        : {}),
      rebuild: async () => [],
      lanesOf: () => [],
      bindings: () => [],
      log: () => {},
    });
  };

  it('no project copy: nothing is written, nothing rebuilt', async () => {
    const { loadProjectFreeEffect } = await import('./free-particles-effect');
    const files = new Map<string, string>();
    const r = await loadProjectFreeEffect(await docsWith(files), async () => {
      throw new Error('no rebuild expected');
    });
    expect(r).toBeNull();
    expect(files.size).toBe(0);
  });

  it.skipIf(!existsSync(wasmEntryPath))(
    'an edited project copy is rebuilt on; the shipped one is not',
    async () => {
      const { loadProjectFreeEffect } = await import('./free-particles-effect');
      const same = new Map([
        ['freeParticles.vfx.json', `${JSON.stringify(FREE_PARTICLES_VFX, null, 2)}\n`],
        ['freeParticlesAcceleration.glsl', FREE_ACCELERATION_MODULE],
      ]);
      expect(
        await loadProjectFreeEffect(await docsWith(same, true), async () => {
          throw new Error('no rebuild expected');
        }),
      ).toBeNull();
      // a module switched off and on again in the panel leaves `enabled: true` (the default)
      const on = {
        ...FREE_PARTICLES_VFX,
        update: FREE_PARTICLES_VFX.update.map((n) => ({ ...n, enabled: true })),
      };
      expect(
        await loadProjectFreeEffect(
          await docsWith(new Map([...same, ['freeParticles.vfx.json', JSON.stringify(on)]]), true),
          async () => {
            throw new Error('no rebuild expected');
          },
        ),
      ).toBeNull();
      const files = new Map([
        ['freeParticles.vfx.json', JSON.stringify(edited)],
        ['freeParticlesAcceleration.glsl', FREE_ACCELERATION_MODULE],
      ]);
      const defs: EffectDef[] = [];
      const r = await loadProjectFreeEffect(await docsWith(files, true), async (def) => {
        defs.push(def);
        return [{ lane: 'free-particles', revision: 1, status: 'applied' }];
      });
      expect(r).toHaveLength(1);
      expect(defs[0]!.initialize[0]).toMatchObject({ params: { seed: 7 } });
    },
  );
});
