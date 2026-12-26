// F6-3: the output's compile record -> the export's shader table (key -> WGSL) and its problems.
import { describe, expect, it } from 'vitest';
import type { CompiledVfxModule, CustomModules, EffectDef } from '@render-riff/vfx';
import type { CompileRequest, CompileResponse } from '../../../../shared/compiler-protocol';
import { shaderKey } from '../../../../shared/export/shader-table';
import { resetActiveVfxLayer, seedLaneEffect } from '../../stage3/vfx/active-layer';
import { effectModulesLoader, moduleCompilerOf } from '../../stage3/vfx/module-files';
import { createVfxDocs, type VfxDocsDeps } from '../../stage3/vfx/vfx-docs';
import { setFreeLaneRun } from '../free-particles-source';
import {
  MODULE_KEEP,
  createCompileRecord,
  forgetCompiles,
  notAppliedProblems,
  recordingCompile,
  shaderTableOf,
} from './compile-record';
import { modulesInUse } from './compile-record-in-use';

const BAD = 'BROKEN';
const diag = { stage: 'parse' as const, message: 'expected ;', location: null };

/** A fake compiler: WGSL = `wgsl(<code>)`; code `BROKEN` fails; `vfxModule:` requests carry the module result. */
async function fakeCompile(req: CompileRequest): Promise<CompileResponse> {
  const ok = !req.code.includes(BAD);
  const wgsl = ok ? `wgsl(${req.code})` : null;
  const result = {
    ok,
    wgsl,
    map: [],
    diagnostics: ok ? [] : [diag],
    assembledGlsl: '',
    fragments: [],
  };
  const base = {
    sketchPath: req.sketchPath,
    fragmentId: req.fragmentId,
    revision: req.revision,
    result,
    hostError: null,
    timing: { convertMs: 0, utilityRoundTripMs: 0, ipcRoundTripMs: 0 },
    wasmLoads: 1,
  };
  if (!req.fragmentId.startsWith('vfxModule:')) return base;
  return {
    ...base,
    vfxModule: {
      ok,
      wgsl,
      entry: 'vm_x_module',
      declaration: null,
      args: [],
      map: [],
      diagnostics: ok ? [] : [{ ...diag, path: null } as never],
    },
  };
}

const req = (sketchPath: string, fragmentId: string, code: string, revision = 1) => ({
  sketchPath,
  fragmentId,
  code,
  revision,
});

describe('compile record (F6-3)', () => {
  it('M4X: a variant the output has left is not in the table', async () => {
    const rec = createCompileRecord();
    const compile = recordingCompile(rec, fakeCompile);
    for (const id of ['map', 'tex:map', 'sdfMaterial:ball:m', 'tex:sdfMaterial:ball:m'])
      await compile(req('sdf/ball.glsl', id, 'x'));
    const all = await shaderTableOf(rec);
    expect(Object.keys(all.table)).toHaveLength(4);
    const { table } = await shaderTableOf(
      rec,
      () => true,
      (t) => t.fragmentId !== 'sdfMaterial:ball:m',
    );
    expect(Object.values(table).map((e) => e.id)).toEqual([
      ...['map', 'tex:map', 'tex:sdfMaterial:ball:m'],
    ]);
  });

  it('covers stage-1, SDF, VFX module and expression requests, keyed by kind', async () => {
    const rec = createCompileRecord();
    const compile = recordingCompile(rec, fakeCompile);
    await compile(req('default', 'acceleration', 'vec3 acc;'));
    await compile(req('sdf/ball.glsl', 'map', 'float map;'));
    await compile(req('post/grade.glsl', 'grade', 'vec3 grade;'));
    // modules and expressions go through module-files' compiler (G2a / G2b)
    const loader = effectModulesLoader(
      async (_dir, path) => `module ${path}`,
      moduleCompilerOf(compile),
    );
    const effect = {
      update: [
        { id: 'lift', module: 'lift.glsl', params: {} },
        { id: 'drag', module: 'Drag', params: { coefficient: { expr: '1.0 + time' } } },
      ],
    };
    const loaded = await loader(effect);
    expect(loaded.errors).toEqual([]);

    const { table, problems } = await shaderTableOf(rec);
    expect(problems).toEqual([]);
    const kinds = Object.values(table).map((e) => `${e.kind}:${e.id}`);
    expect(kinds.sort()).toEqual([
      'slot:acceleration',
      'slot:grade',
      'slot:map',
      'vfxExpr:xp_drag_coefficient',
      'vfxModule:lift',
    ]);
    const key = await shaderKey({ fragmentId: 'map', code: 'float map;' });
    expect(table[key]).toMatchObject({ source: 'sdf/ball.glsl', text: 'wgsl(float map;)' });
    const lift = Object.values(table).find((e) => e.id === 'lift');
    expect(lift?.vfxModule?.entry).toBe('vm_x_module');
    for (const [k, e] of Object.entries(table))
      expect(k).toBe(await shaderKey({ fragmentId: fragmentOf(e), code: codeOf(e) }));
  });

  it('keeps only the newest success per slot; module entries of the same id stay apart', async () => {
    const rec = createCompileRecord();
    const compile = recordingCompile(rec, fakeCompile);
    await compile(req('default', 'acceleration', 'v1', 1));
    await compile(req('default', 'acceleration', 'v2', 2));
    await compile(req('sdf/a.glsl', 'map', 'same'));
    await compile(req('sdf/b.glsl', 'map', 'same'));
    // two effects with a stack entry `m` each (same fragment id, other code)
    await compile(req('vfx', 'vfxModule:m', 'effect A'));
    await compile(req('vfx', 'vfxModule:m', 'effect B'));
    const { table } = await shaderTableOf(rec);
    const codes = Object.values(table).map((e) => e.text);
    expect(codes.sort()).toEqual(['wgsl(effect A)', 'wgsl(effect B)', 'wgsl(same)', 'wgsl(v2)']);
  });

  it('reports the latest failed compile of a target (and keeps the last good WGSL)', async () => {
    const rec = createCompileRecord();
    const compile = recordingCompile(rec, fakeCompile);
    await compile(req('post/grade.glsl', 'grade', 'good'));
    await compile(req('post/grade.glsl', 'grade', `${BAD} grade`, 2));
    await compile(req('vfx', 'vfxModule:xp_m_size', `${BAD} expr`));
    const { table, problems } = await shaderTableOf(rec);
    expect(Object.values(table).map((e) => e.text)).toEqual(['wgsl(good)']);
    expect(problems).toEqual([
      expect.objectContaining({
        type: 'compile-failed',
        kind: 'slot',
        id: 'grade',
        source: 'post/grade.glsl',
        diagnostics: [diag],
      }),
      expect.objectContaining({ type: 'compile-failed', kind: 'vfxExpr', id: 'xp_m_size' }),
    ]);
    // fixed again: no problem
    await compile(req('post/grade.glsl', 'grade', 'fixed', 3));
    const again = await shaderTableOf(rec);
    expect(again.problems.map((p) => p.type === 'compile-failed' && p.id)).toEqual(['xp_m_size']);
  });

  it('reports a host error / a rejected compile as failed', async () => {
    const rec = createCompileRecord();
    const compile = recordingCompile(rec, async (r) => {
      if (r.fragmentId === 'material.a') throw new Error('utility gone');
      return { ...(await fakeCompile(r)), result: null, hostError: 'crashed' };
    });
    await compile(req('field/f', 'fieldUpdate', 'x')).catch(() => {});
    await expect(compile(req('materials/a.glsl', 'material.a', 'x'))).rejects.toThrow(
      'utility gone',
    );
    const { table, problems } = await shaderTableOf(rec);
    expect(table).toEqual({});
    expect(problems.map((p) => p.type === 'compile-failed' && p.message)).toEqual([
      'crashed',
      'utility gone',
    ]);
  });

  it('G5R S1: two functions on one path: only the one asked for is out of use or forgotten', async () => {
    const rec = createCompileRecord();
    const compile = recordingCompile(rec, async () => {
      throw new Error('down');
    });
    for (const id of ['grade', 'post.x'])
      await compile(req('post/x', id, 'text', 1)).catch(() => {});
    const isX = (t: { fragmentId: string }) => t.fragmentId === 'post.x';
    const left = async (inUse?: (t: { fragmentId: string }) => boolean) =>
      (await shaderTableOf(rec, inUse)).problems.map((p) => 'id' in p && p.id);
    expect(await left()).toEqual(['grade', 'post.x']);
    expect(await left((t) => !isX(t))).toEqual(['grade']);
    forgetCompiles(rec, isX);
    expect(await left()).toEqual(['grade']);
  });

  it('ignores an older response that arrives after a newer one', async () => {
    const rec = createCompileRecord();
    let release: () => void = () => {};
    const slow = new Promise<void>((r) => (release = r));
    const compile = recordingCompile(rec, async (r) => {
      if (r.code === 'old') await slow;
      return fakeCompile(r);
    });
    const first = compile(req('default', 'acceleration', 'old', 1));
    await compile(req('default', 'acceleration', 'new', 2));
    release();
    await first;
    const { table } = await shaderTableOf(rec);
    expect(Object.values(table).map((e) => e.text)).toEqual(['wgsl(new)']);
  });
});

describe('compile record: the bound on module entries (RD1 M3)', () => {
  const compiled = { entry: 'x' } as unknown as CompiledVfxModule;

  it('keeps what a running effect uses, however many newer texts were compiled', async () => {
    // effect B: a module file and an expression, compiled once when it was opened
    let running: CustomModules[] = [
      new Map([
        ['lift', { path: 'lift.glsl', source: 'B lift', compiled }],
        ['a_b.size', { path: 'a_b.size', source: 'B size', compiled }],
      ]),
    ];
    const rec = createCompileRecord(() => running);
    const compile = recordingCompile(rec, fakeCompile);
    await compile(req('vfx', 'vfxModule:lift', 'B lift'));
    await compile(req('vfx', 'vfxModule:xp_3_a_b_size', 'B size'));
    // same text, another entry id: not what runs
    await compile(req('vfx', 'vfxModule:other', 'B lift'));
    const editA = async (from: number) => {
      for (let i = from; i < from + MODULE_KEEP + 10; i++)
        await compile(req('vfx', 'vfxModule:m', `A ${i}`, i));
    };
    await editA(0);
    const ids = async () => Object.values((await shaderTableOf(rec)).table).map((e) => e.id);
    expect(await ids()).toEqual(expect.arrayContaining(['lift', 'xp_3_a_b_size']));
    expect(await ids()).not.toContain('other');
    expect(rec.modules.size).toBe(MODULE_KEEP + 2);
    // no longer in use: they count and go like any other text
    running = [];
    await editA(1000);
    expect(await ids()).not.toContain('lift');
    expect(rec.modules.size).toBe(MODULE_KEEP);
  });

  it('modulesInUse: the stage-3 effects, the free lanes and the effect documents', () => {
    const [seeded, free, doc] = ['seeded', 'free', 'doc'].map(
      (source): CustomModules => new Map([['m', { path: 'm.glsl', source, compiled }]]),
    );
    resetActiveVfxLayer();
    seedLaneEffect('mine', { id: 'mine' } as EffectDef, seeded);
    setFreeLaneRun({ def: { id: 'free' } as EffectDef, modules: free! });
    const docs = createVfxDocs({} as VfxDocsDeps);
    docs.files.set('d', {
      name: 'd',
      text: null,
      history: null,
      problems: [],
      modules: doc!,
      build: null,
    });
    expect(modulesInUse(docs)).toEqual([seeded, free, doc]);
    expect(modulesInUse(null)).toEqual([seeded, free]);
    setFreeLaneRun(null);
    resetActiveVfxLayer();
  });
});

describe('not-applied functions (F6-3)', () => {
  const files: Record<string, string> = {
    'default/acceleration.glsl': 'applied text',
    'post/grade.glsl': 'edited on disk',
    'sdf/ball.glsl': 'ball',
    'materials/a.glsl': 'a',
    'vfx/lift.glsl': 'lift',
  };
  const read = async (sketch: string, file: string) => {
    const t = files[`${sketch}/${file}`];
    if (t === undefined) throw new Error('ENOENT');
    return t;
  };

  it('reports a function whose file differs from the applied text or cannot be read', async () => {
    const applied = new Map([
      ['free-particles.acceleration', 'applied text'],
      ['post.grade', 'applied in the output only'],
      ['sdf.ball', 'ball'],
      ['material.a', 'a'],
      ['vfxModule.lift', 'lift'],
      ['material.b', 'never saved'],
      ['scene.surface', 'an old last-good entry: no such function'],
    ]);
    const problems = await notAppliedProblems(applied, read, {});
    expect(problems).toEqual([
      expect.objectContaining({
        type: 'not-applied',
        functionId: 'post.grade',
        file: 'post/grade.glsl',
      }),
      expect.objectContaining({
        type: 'not-applied',
        functionId: 'material.b',
        file: 'materials/b.glsl',
      }),
    ]);
  });

  it('F6-14: a saved free-lane file that was never applied is reported; untouched default is not', async () => {
    const dflt = (await import('../../fixtures/acceleration-default.glsl?raw')).default;
    const readWith = (text: string | null) => async (sketch: string, file: string) => {
      if (sketch === 'default' && file === 'acceleration.glsl') {
        if (text === null) throw new Error('ENOENT');
        return text;
      }
      throw new Error('ENOENT');
    };
    const none = new Map<string, string>();
    expect(await notAppliedProblems(none, readWith(dflt), {})).toEqual([]);
    expect(await notAppliedProblems(none, readWith(null), {})).toEqual([]);
    expect(await notAppliedProblems(none, readWith('vec3 acceleration(){}'), {})).toEqual([
      expect.objectContaining({
        type: 'not-applied',
        functionId: 'free-particles.acceleration',
        file: 'default/acceleration.glsl',
        message: expect.stringContaining('save and apply it'),
      }),
    ]);
    // applied and equal to the file: not reported
    const applied = new Map([['free-particles.acceleration', 'vec3 acceleration(){}']]);
    expect(await notAppliedProblems(applied, readWith('vec3 acceleration(){}'), {})).toEqual([]);
    // changed after the last apply: reported once
    expect(await notAppliedProblems(applied, readWith('changed'), {})).toHaveLength(1);
  });

  it('M2e: a material shader applied but not saved is reported with its file', async () => {
    const applied = new Map([
      ['material.tint', 'edited'],
      ['material.blue', 'saved'],
    ]);
    const read = async (_dir: string, file: string) => {
      if (file === 'acceleration.glsl') throw new Error('ENOENT');
      return 'saved';
    };
    expect(await notAppliedProblems(applied, read, {})).toEqual([
      expect.objectContaining({ functionId: 'material.tint', file: 'materials/tint.glsl' }),
    ]);
  });

  it('G5P7: a post shader applied but not saved is reported with its file, a pass that is off too', async () => {
    const applied = new Map([
      ['post.scan', 'edited'],
      ['post.flat', 'saved'],
      ['post.grade', 'saved'],
    ]);
    const read = async (_dir: string, file: string) => {
      if (file === 'acceleration.glsl') throw new Error('ENOENT');
      return 'saved';
    };
    const problems = await notAppliedProblems(applied, read, {});
    expect(problems).toEqual([
      expect.objectContaining({ functionId: 'post.scan', file: 'post/scan.glsl' }),
    ]);
    expect(problems[0]!.message).toContain('post/scan.glsl');
  });

  it('follows the project function file map', async () => {
    const applied = new Map([
      ['free-particles.acceleration', 'applied text'],
      ['post.grade', 'edited on disk'],
    ]);
    expect(await notAppliedProblems(applied, read, {})).toEqual([]);
    const moved = await notAppliedProblems(applied, read, { 'post.grade': 'looks/grade.glsl' });
    expect(moved).toEqual([expect.objectContaining({ file: 'looks/grade.glsl' })]);
  });
});

function fragmentOf(e: { kind: string; id: string }): string {
  return e.kind === 'slot' ? e.id : `vfxModule:${e.id}`;
}
function codeOf(e: { text: string }): string {
  return e.text.slice('wgsl('.length, -1);
}
