import { describe, expect, it, vi } from 'vitest';
import type { MaterialDeclaration } from '@render-riff/scene';
import type { CompileResult } from '@render-riff/shader-compiler-wasm/types';
import type { CompileRequest, CompileResponse } from '../../../shared/compiler-protocol';
import type { FolderWatchHandlers, SketchApi } from '../../../shared/preload-api';
import type { EditorDiagnostic } from '../editor/diagnostics';
import type { MaterialsReport } from './protocol/material-report';
import {
  applyMaterial,
  changedMaterialFile,
  createMaterials,
  frameMaterials,
  materialFunctionsOf,
  MAX_MATERIAL_SLOTS,
  pendingMaterials,
  statsMaterials,
  syncMaterials,
  watchMaterials,
} from './material-files';
import { restoreFileSlots } from './file-slots';
import { isOldVariant, unreadableImages } from './material-images';
import { savedMaterialFile, stateMaterial } from './material-state';
import { textureKit } from './testing/texture-kit';

const DECLARED = /params: (\w+)=([\d.]+)/;

/** A compiler: `broken` fails at that word; `params: name=default` declares one float. */
function compileFake(req: CompileRequest): CompileResponse {
  const at = req.code.indexOf('broken');
  const p = DECLARED.exec(req.code);
  const material: MaterialDeclaration = {
    doc: null,
    params: p
      ? [
          {
            name: p[1]!,
            type: 'float',
            default: [Number(p[2])],
            min: 0,
            max: 10,
            unit: null,
            doc: '',
            offset: 0,
            size: 1,
          },
        ]
      : [],
    ...(req.code.includes('"mask"')
      ? { textures: [{ name: 'mask', doc: '', colorSpace: 'linear', slot: 0 }] }
      : {}),
  };
  return {
    sketchPath: req.sketchPath,
    fragmentId: req.fragmentId,
    revision: req.revision,
    result: {
      ok: at < 0,
      wgsl: at < 0 ? '/* wgsl */' : null,
      map: [],
      diagnostics:
        at < 0
          ? []
          : [
              {
                stage: 'parse',
                message: 'nope',
                location: { fragmentId: req.fragmentId, utf16: { start: at, end: at + 6 } },
              },
            ],
      assembledGlsl: '',
      fragments: [],
      ...(at < 0 ? { material } : {}),
    } as unknown as CompileResult,
    hostError: null,
    timing: { convertMs: 0, utilityRoundTripMs: 0, ipcRoundTripMs: 0 },
    wasmLoads: 1,
  };
}

vi.stubGlobal('GPUBufferUsage', { VERTEX: 32, COPY_DST: 8, UNIFORM: 64, STORAGE: 128 });

const fakeDevice = () =>
  ({
    pushErrorScope: () => {},
    popErrorScope: async () => null,
    createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipelineAsync: async () => ({}),
  }) as unknown as GPUDevice;

const json = (id: string, rest: Record<string, unknown> = {}) =>
  JSON.stringify({ version: 1, id, ...rest });

function setup(
  files: Record<string, string>,
  o: {
    restored?: Record<string, string>;
    skipped?: string;
    images?: ReturnType<typeof textureKit>;
  } = {},
) {
  const disk = new Map(Object.entries(files));
  const gpu = { device: fakeDevice() as GPUDevice | null };
  const compiled: CompileRequest[] = [];
  const loads: string[] = [];
  const unreadable = new Set<string>();
  /** The files whose read does not end before the promise does. */
  const slow = new Map<string, Promise<void>>();
  const diags = new Map<string, readonly EditorDiagnostic[]>();
  const log: [string, string][] = [];
  const applied = new Map(Object.entries(o.restored ?? {}));
  const user = new Set<string>();
  const shaders: string[][] = [];
  const reports: MaterialsReport[] = [];
  let clock = 0;
  let watching: FolderWatchHandlers | undefined;
  let restored!: () => void;
  const ready = new Promise<void>((r) => (restored = r));
  if (!o.restored) restored();
  const sketch: SketchApi = {
    list: async () => [...disk.keys()].sort(),
    load: async (_dir, file) => {
      loads.push(file!);
      await slow.get(file!);
      if (unreadable.has(file!)) throw new Error('busy');
      const t = disk.get(file!);
      if (t === undefined) throw new Error('ENOENT');
      return t;
    },
    functionFiles: async () => ({}),
    save: async () => {},
    replace: async () => ({ ok: true }),
    onExternalChange: () => () => {},
    watchFolder: (folder, on) => {
      expect(folder).toBe('materials');
      watching = on;
      return () => (watching = undefined);
    },
  };
  const m = createMaterials({
    device: () => gpu.device,
    acquire: async () => gpu.device!,
    compile: async (req) => {
      compiled.push(req);
      return compileFake(req);
    },
    onDiagnostics: (id, list) => {
      diags.set(id, list);
      for (const x of list) log.push([id, x.message]);
    },
    sketch,
    ready: () => ready,
    hasSource: (id) => user.has(id) || id === o.skipped,
    skipped: (id) => id === o.skipped,
    appliedText: (id) => applied.get(id),
    onAutoApplied: (id, text) => void applied.set(id, text),
    onReleased: (id) => void applied.delete(id),
    now: () => clock,
    ...(o.images ? { textures: o.images.api, images: o.images.images } : {}),
    onChange: (now) => {
      reports.push(now);
      if (now.files.join() !== (shaders.at(-1)?.join() ?? '')) shaders.push(now.files);
    },
  });
  /** Frames until nothing is in flight. */
  const settle = async () => {
    for (let i = 0; i < 12; i++) {
      frameMaterials(m);
      await new Promise((r) => setTimeout(r, 0));
    }
  };
  return {
    m,
    disk,
    gpu,
    compiled,
    loads,
    unreadable,
    slow,
    diags,
    log,
    applied,
    user,
    shaders,
    reports,
    settle,
    restored,
    advance: (ms: number) => void (clock += ms),
    of: (id: string) => m.source.of(id),
    change: (file: string, text: string) => {
      disk.set(file, text);
      return changedMaterialFile(m, file, text);
    },
    watching: () => watching,
    add: (file: string, text: string) => {
      disk.set(file, text);
      watching!.onChange({ folder: 'materials', file, kind: 'added', text });
    },
    remove: (file: string) => {
      disk.delete(file);
      watching!.onChange({ folder: 'materials', file, kind: 'removed' });
    },
    messages: (id: string) => (diags.get(id) ?? []).map((x) => x.message),
  };
}

const STRIPES = '// params: width=0.5';

describe('material files (M2b)', () => {
  it('materials that name one GLSL file share a pipeline; no shader = none', async () => {
    const t = setup({
      'a.material.json': json('a', { shader: 's.glsl', values: { width: 2 } }),
      'b.material.json': json('b', { shader: 's.glsl' }),
      'plain.material.json': json('plain', { values: { roughness: 0.1 } }),
      's.glsl': STRIPES,
    });
    const ids = ['a', 'b', 'plain'];
    expect(pendingMaterials(t.m, ids)).toHaveLength(3);
    syncMaterials(t.m, ids);
    await t.settle();
    expect(pendingMaterials(t.m, ids)).toEqual([]);
    expect(statsMaterials(t.m)).toMatchObject({
      builds: 1,
      files: [{ id: 'material.s', state: 'done', revision: 1 }],
    });
    expect(t.compiled.map((c) => [c.sketchPath, c.fragmentId])).toEqual([
      ['materials/s.glsl', 'material.s'],
    ]);
    expect(t.of('a').values?.user?.get('width')).toBe(2);
    expect(t.of('b').values?.user?.get('width')).toBe(0.5);
    expect(t.of('plain')).toEqual({
      shader: null,
      values: { roughness: 0.1 },
      declaration: undefined,
    });
    expect(t.m.source.pipeline('s.glsl', t.gpu.device!)).not.toBeNull();
    expect(materialFunctionsOf(t.m, ids)).toEqual(['material.s']);
    expect(t.log).toEqual([]);
  });

  it('a missing default is silent; another missing file is reported once, and found when used anew', async () => {
    const t = setup({});
    syncMaterials(t.m, ['default', 'gone']);
    await t.settle();
    syncMaterials(t.m, ['default', 'gone']);
    await t.settle();
    expect(t.log).toEqual([
      ['materials/gone.material.json', 'no such file: the built-in look is used'],
    ]);
    expect(t.of('default')).toEqual({ shader: null, values: null, declaration: undefined });
    expect(t.of('gone').values).toBeNull();
    expect(t.loads).toEqual([]);
    t.disk.set('gone.material.json', json('gone', { values: { metallic: 1 } }));
    syncMaterials(t.m, []);
    t.advance(5000);
    syncMaterials(t.m, ['gone']);
    await t.settle();
    expect(t.of('gone').values).toEqual({ metallic: 1 });
    expect(t.messages('materials/gone.material.json')).toEqual([]);
  });

  it('a value edit moves the revision and builds no pipeline; nothing changed = the same revision', async () => {
    const t = setup({
      'a.material.json': json('a', { shader: 's.glsl', values: { width: 1 } }),
      's.glsl': STRIPES,
    });
    syncMaterials(t.m, ['a']);
    await t.settle();
    const before = t.m.source.revision();
    syncMaterials(t.m, ['a']); // a scene edit that changes no material
    await t.settle();
    expect(t.m.source.revision()).toBe(before);
    expect(t.change('a.material.json', json('a', { shader: 's.glsl', values: { width: 3 } }))).toBe(
      true,
    );
    await t.settle();
    expect(t.m.source.revision()).toBeGreaterThan(before);
    expect(t.of('a').values?.user?.get('width')).toBe(3);
    expect(statsMaterials(t.m).builds).toBe(1);
  });

  it('a file that stops parsing keeps the last good version; its problem goes with the fix', async () => {
    const t = setup({ 'a.material.json': json('a', { values: { roughness: 0.2 } }) });
    syncMaterials(t.m, ['a']);
    await t.settle();
    t.change('a.material.json', '{');
    await t.settle();
    expect(t.of('a').values).toEqual({ roughness: 0.2 });
    expect(t.log).toHaveLength(1);
    expect(t.log[0]![1]).toMatch(/^not JSON/);
    t.change('a.material.json', json('a', { values: { roughness: 0.3 } }));
    await t.settle();
    expect(t.of('a').values).toEqual({ roughness: 0.3 });
    expect(t.messages('materials/a.material.json')).toEqual([]);
  });

  it('values the shader does not take are reported once it is known, by name', async () => {
    const t = setup({
      'a.material.json': json('a', { shader: 's.glsl', values: { width: 99, nope: 1 } }),
      's.glsl': STRIPES,
    });
    syncMaterials(t.m, ['a']);
    await t.settle();
    expect(t.messages('materials/a.material.json')).toEqual([
      'values.width: out of range [0, 10] (this value is ignored)',
      'values.nope: the material has no such param (this value is ignored)',
    ]);
    expect(t.of('a').values?.user?.get('width')).toBe(0.5);
  });

  it('F4R: a material file that could not be read is read again after a backoff, as a GLSL file is', async () => {
    const t = setup({ 'a.material.json': json('a', { values: { roughness: 0.3 } }) });
    t.unreadable.add('a.material.json');
    syncMaterials(t.m, ['a']);
    await t.settle();
    expect(t.messages('materials/a.material.json')).toEqual(['cannot load: busy']);
    expect(t.loads).toHaveLength(1);
    t.advance(999);
    await t.settle();
    expect(t.loads).toHaveLength(1);
    t.advance(1);
    await t.settle();
    expect(t.loads).toHaveLength(2);
    // the second wait is twice as long; the message stays meanwhile
    t.unreadable.clear();
    t.advance(1999);
    await t.settle();
    expect(t.loads).toHaveLength(2);
    expect(t.messages('materials/a.material.json')).toEqual(['cannot load: busy']);
    t.advance(1);
    await t.settle();
    expect(t.messages('materials/a.material.json')).toEqual([]);
    expect(t.of('a').values).toEqual({ roughness: 0.3 });
    // one the scene does not use is not asked for
    t.unreadable.add('b.material.json');
    t.disk.set('b.material.json', json('b'));
    syncMaterials(t.m, ['b']);
    await t.settle();
    syncMaterials(t.m, ['a']);
    const { length } = t.loads;
    t.advance(60_000);
    await t.settle();
    expect(t.loads).toHaveLength(length);
  });

  it('F4R: `declarations` moves with a declaration, not with a value', async () => {
    const t = setup({
      'a.material.json': json('a', { shader: 's.glsl' }),
      's.glsl': STRIPES,
    });
    syncMaterials(t.m, ['a']);
    await t.settle();
    const { source } = t.m;
    const [revision, declarations] = [source.revision(), source.declarations()];
    expect(declarations).toBeGreaterThan(0);
    t.change('a.material.json', json('a', { shader: 's.glsl', values: { width: 3 } }));
    await t.settle();
    expect(t.of('a').values?.user?.get('width')).toBe(3);
    expect(source.revision()).toBeGreaterThan(revision);
    expect(source.declarations()).toBe(declarations);
    t.change('s.glsl', '// params: width=0.7');
    await t.settle();
    expect(source.declarations()).toBeGreaterThan(declarations);
  });

  it('F4R: a declared default outside its range is a warning of the material, the nearest value is used', async () => {
    const t = setup({
      'a.material.json': json('a', { shader: 's.glsl' }),
      's.glsl': '// params: width=99',
    });
    syncMaterials(t.m, ['a']);
    await t.settle();
    expect(t.messages('materials/a.material.json')).toEqual([
      'param width: declared default: out of range [0, 10] (the nearest value is used)',
    ]);
    expect(t.of('a').values?.user?.get('width')).toBe(10);
    expect(t.of('a').declaration?.params[0]!.default).toEqual([10]);
    expect(stateMaterial(t.m, 'a')).toMatchObject({ state: 'ready', errors: [] });
    t.change('s.glsl', STRIPES);
    await t.settle();
    expect(t.messages('materials/a.material.json')).toEqual([]);
  });

  it('a GLSL edit that does not compile keeps pipeline and params; the diagnostic has range and line', async () => {
    const t = setup({ 'a.material.json': json('a', { shader: 's.glsl' }), 's.glsl': STRIPES });
    syncMaterials(t.m, ['a']);
    await t.settle();
    const pipeline = t.m.source.pipeline('s.glsl', t.gpu.device!);
    t.change('s.glsl', '// params: other=1\n\nbroken');
    await t.settle();
    expect(t.m.source.pipeline('s.glsl', t.gpu.device!)).toBe(pipeline);
    expect(t.of('a').values?.user?.has('width')).toBe(true);
    expect(t.diags.get('material.s')).toEqual([
      expect.objectContaining({
        path: 'materials/s.glsl',
        message: 'nope',
        range: { from: 20, to: 26 },
        // for a window that does not hold the file's text
        position: { line: 3, col: 1 },
      }),
    ]);
    // the fix: the new declaration comes with the new pipeline
    t.change('s.glsl', '// params: other=1');
    await t.settle();
    expect(t.of('a').values?.user?.get('other')).toBe(1);
    expect(t.of('a').values?.user?.has('width')).toBe(false);
    expect(t.messages('material.s')).toEqual([]);
    expect(t.applied.get('material.s')).toBe('// params: other=1');
  });

  it('a material switched to a shader that does not compile keeps the one it had', async () => {
    const t = setup({
      'a.material.json': json('a', { shader: 's.glsl', values: { width: 1 } }),
      's.glsl': STRIPES,
      'bad.glsl': 'broken',
    });
    syncMaterials(t.m, ['a']);
    await t.settle();
    t.change('a.material.json', json('a', { shader: 'bad.glsl', values: { roughness: 1 } }));
    await t.settle();
    expect(t.of('a')).toMatchObject({ shader: 's.glsl' });
    expect(t.of('a').values?.user?.get('width')).toBe(1);
    expect(t.messages('material.bad')).toEqual(['nope']);
    t.change('bad.glsl', 'ok now');
    await t.settle();
    expect(t.of('a')).toMatchObject({ shader: 'bad.glsl', values: { roughness: 1 } });
  });

  it('M2c: the GLSL files the materials in use name are told on a change only', async () => {
    const t = setup({
      'a.material.json': json('a', { shader: 's.glsl' }),
      'b.material.json': json('b', { shader: 'gone.glsl' }),
      's.glsl': STRIPES,
    });
    syncMaterials(t.m, ['a']);
    await t.settle();
    expect(t.shaders).toEqual([['s.glsl']]);
    syncMaterials(t.m, ['a', 'b']);
    await t.settle();
    // a missing file too: opening it in the Code tab creates it
    expect(t.shaders).toEqual([['s.glsl'], ['gone.glsl', 's.glsl']]);
    syncMaterials(t.m, []);
    await t.settle();
    expect(t.shaders.at(-1)).toEqual([]);
  });

  it('M2b-3: tells state, values, declaration and the files of the project, on a change only', async () => {
    const t = setup({
      'a.material.json': json('a', { shader: 's.glsl', values: { roughness: 0.3, nope: 1 } }),
      'other.material.json': json('other'),
      's.glsl': STRIPES,
    });
    const end = watchMaterials(t.m);
    t.watching()!.onFiles([...t.disk].map(([file, text]) => ({ file, text })));
    syncMaterials(t.m, ['a', 'gone', 'default']);
    await t.settle();
    const last = () => t.reports.at(-1)!;
    const of = (id: string) => last().materials.find((m) => m.id === id)!;
    expect(last().project).toEqual(['a', 'other']);
    expect(of('a')).toMatchObject({
      ...{ state: 'ok', problem: null, shader: 's.glsl' },
      declaration: { params: [{ name: 'width' }] },
    });
    expect(Object.keys(of('a').values).sort()).toEqual(['roughness', 'width']);
    expect(of('gone')).toMatchObject({ state: 'missing', declaration: null, values: {} });
    expect(of('gone').problem).toMatch(/no such file/);
    // no default.material.json: the built-in material, which has no declared params
    expect(of('default')).toMatchObject({ state: 'missing', problem: null });
    expect(of('default')).not.toHaveProperty('declaration');
    expect(structuredClone(last())).toEqual(last());

    const told = t.reports.length;
    await t.settle();
    expect(t.reports).toHaveLength(told);
    t.change('a.material.json', json('a', { shader: 's.glsl', values: { roughness: 0.9 } }));
    await t.settle();
    expect(t.reports).toHaveLength(told + 1);
    expect(of('a').values['roughness']).toBe(0.9);
    // a file no mesh names: only the list changes
    t.add('new.material.json', json('new'));
    t.remove('other.material.json');
    await t.settle();
    expect(last().project).toEqual(['a', 'new']);
    end();
  });

  it('a missing GLSL file is reported once and read again when a material names it anew', async () => {
    const t = setup({ 'a.material.json': json('a', { shader: 's.glsl' }) });
    syncMaterials(t.m, ['a']);
    await t.settle();
    t.advance(60_000);
    await t.settle(); // nothing polls
    expect(t.loads.filter((f) => f === 's.glsl')).toHaveLength(1);
    expect(t.messages('material.s')).toEqual(['cannot load materials/s.glsl: no such file']);
    t.disk.set('s.glsl', STRIPES);
    t.change('a.material.json', json('a', { shader: 's.glsl', values: { width: 1 } }));
    await t.settle();
    expect(t.of('a').values?.user?.get('width')).toBe(1);
    expect(t.messages('material.s')).toEqual([]);
  });

  it('the file wins over the restored source, which stays when the file does not compile', async () => {
    const files = { 'a.material.json': json('a', { shader: 's.glsl' }), 's.glsl': 'broken' };
    const t = setup(files, { restored: { 'material.s': STRIPES } });
    syncMaterials(t.m, ['a']);
    await t.settle();
    expect(t.compiled).toEqual([]); // waits for the restore
    const restoring = applyMaterial(t.m, 'material.s', STRIPES);
    await t.settle();
    expect((await restoring)?.status).toBe('applied');
    t.restored();
    await t.settle();
    expect(t.compiled.map((c) => c.code)).toEqual([STRIPES, 'broken']);
    expect(t.of('a').values?.user?.get('width')).toBe(0.5);
    // the same text on disk: not compiled again
    const same = setup({ ...files, 's.glsl': STRIPES }, { restored: { 'material.s': STRIPES } });
    const again = applyMaterial(same.m, 'material.s', STRIPES);
    await same.settle();
    await again;
    same.restored();
    syncMaterials(same.m, ['a']);
    await same.settle();
    expect(same.compiled).toHaveLength(1);
    expect(same.loads).toContain('s.glsl');
  });

  it('an apply of the user is not overwritten by the file, an outside edit after it is taken', async () => {
    const t = setup({ 'a.material.json': json('a', { shader: 's.glsl' }), 's.glsl': STRIPES });
    t.user.add('material.s');
    const apply = applyMaterial(t.m, 'material.s', '// params: mine=1');
    syncMaterials(t.m, ['a']);
    await t.settle();
    expect((await apply)?.status).toBe('applied');
    expect(t.of('a').values?.user?.has('mine')).toBe(true);
    t.change('s.glsl', '// params: theirs=1');
    await t.settle();
    expect(t.of('a').values?.user?.has('theirs')).toBe(true);
  });

  it('device lost: built-in until the source is applied again, then the material as before', async () => {
    const t = setup({
      'a.material.json': json('a', { shader: 's.glsl', values: { width: 2 } }),
      's.glsl': STRIPES,
    });
    syncMaterials(t.m, ['a']);
    await t.settle();
    t.gpu.device = null;
    const next = fakeDevice();
    expect(t.m.source.pipeline('s.glsl', next)).toBeNull();
    t.gpu.device = next;
    void applyMaterial(t.m, 'material.s', t.applied.get('material.s')!); // what the service does
    await t.settle();
    expect(t.m.source.pipeline('s.glsl', next)).not.toBeNull();
    expect(t.of('a').values?.user?.get('width')).toBe(2);
  });

  it('G5R C3, C4: a shader nothing uses is not reported; one the crash-loop breaker left out is', async () => {
    const t = setup(
      {
        'a.material.json': json('a', { shader: 's.glsl' }),
        'b.material.json': json('b', { shader: 'x.glsl' }),
        's.glsl': 'broken',
        'x.glsl': STRIPES,
      },
      { skipped: 'material.x' },
    );
    const used = async (...ids: string[]) => {
      syncMaterials(t.m, ids);
      await t.settle();
      return [t.messages('material.s'), t.messages('material.x')];
    };
    const both = [['nope'], [expect.stringMatching(/did not survive/)]];
    expect(await used('a', 'b')).toEqual(both);
    expect(stateMaterial(t.m, 'b')).toMatchObject({
      state: 'failed',
      errors: [expect.stringMatching(/x\.glsl: .*did not survive/)],
    });
    expect(await used()).toEqual([[], []]);
    expect(await used('a', 'b')).toEqual(both);
  });

  it('G5R C1: a loss: an edit during it wins, a broken file keeps its diagnostic, the last good text draws', async () => {
    const t = setup({ 'a.material.json': json('a', { shader: 's.glsl' }), 's.glsl': STRIPES });
    syncMaterials(t.m, ['a']);
    await t.settle();
    const cycle = async (text: string) => {
      t.gpu.device = null;
      t.change('s.glsl', text);
      await t.settle();
      t.gpu.device = fakeDevice();
      restoreFileSlots(t.m.slots);
      await t.settle();
      return [
        t.applied.get('material.s'),
        t.messages('material.s'),
        t.m.source.pipeline('s.glsl', t.gpu.device) !== null,
      ];
    };
    const edited = '// params: width=2';
    expect(await cycle(edited)).toEqual([edited, [], true]);
    expect(await cycle('broken')).toEqual([edited, ['nope'], true]);
  });

  it('over the caps: one diagnostic each; slots of unused shaders are given to new ones', async () => {
    const names = Array.from({ length: MAX_MATERIAL_SLOTS + 1 }, (_, i) => `m${i}`);
    const files = Object.fromEntries(
      [...names, 'default'].flatMap((n) => [
        [`${n}.material.json`, json(n, { shader: `${n}.glsl` })],
        [`${n}.glsl`, STRIPES],
      ]),
    );
    const t = setup(files);
    syncMaterials(t.m, [...names, 'default']);
    await t.settle();
    syncMaterials(t.m, [...names, 'default']);
    await t.settle();
    expect(t.log.map(([id]) => id)).toEqual([
      'materials/m16.material.json',
      'materials/m17.material.json',
    ]);
    expect(t.of('default').shader).toBe('default.glsl');
    expect(statsMaterials(t.m).files).toHaveLength(MAX_MATERIAL_SLOTS);
    // another scene: its two materials get slots, nothing is reported any more
    syncMaterials(t.m, ['m16', 'm17']);
    await t.settle();
    expect(t.of('m17').values?.user?.get('width')).toBe(0.5);
    expect(t.m.source.pipeline('m17.glsl', t.gpu.device!)).not.toBeNull();
    expect(t.messages('materials/m17.material.json')).toEqual([]);
    expect(statsMaterials(t.m).files).toHaveLength(MAX_MATERIAL_SLOTS);
    expect(t.applied.size).toBe(MAX_MATERIAL_SLOTS);
  });

  it('with every slot in use, a material that names a new shader gets the slot of its old one', async () => {
    const names = Array.from({ length: MAX_MATERIAL_SLOTS - 1 }, (_, i) => `m${i}`).concat(
      'default',
    );
    const t = setup({
      ...Object.fromEntries(
        names.flatMap((n) => [
          [`${n}.material.json`, json(n, { shader: `${n}.glsl` })],
          [`${n}.glsl`, STRIPES],
        ]),
      ),
      'x.glsl': STRIPES,
    });
    syncMaterials(t.m, names);
    await t.settle();
    t.change('m0.material.json', json('m0', { shader: 'x.glsl' }));
    await t.settle();
    expect(t.log).toEqual([]);
    expect(t.of('m0').shader).toBe('x.glsl');
    expect(t.m.source.pipeline('x.glsl', t.gpu.device!)).not.toBeNull();
    expect(t.applied.has('material.m0')).toBe(false);
  });

  it('a file that cannot be read (the watch cap) is reported by name, and the rest goes on', async () => {
    const t = setup({
      'a.material.json': json('a'),
      'b.material.json': json('b', { values: { metallic: 1 } }),
    });
    const load = t.m.d.sketch!.load;
    t.m.d.sketch!.load = (dir, file) =>
      file === 'a.material.json'
        ? Promise.reject(new Error('sketch: too many watched files (max 64)'))
        : load(dir, file);
    syncMaterials(t.m, ['a', 'b']);
    await t.settle();
    expect(t.log).toEqual([
      ['materials/a.material.json', 'cannot load: sketch: too many watched files (max 64)'],
    ]);
    expect(t.of('b').values).toEqual({ metallic: 1 });
  });
});

const GONE = 'the file is gone: its last version is used until it comes back';

describe('the watch of materials/ (G5P3a)', () => {
  const watched = async (files: Record<string, string>, ids: string[]) => {
    const t = setup(files);
    watchMaterials(t.m);
    t.watching()!.onFiles([]);
    syncMaterials(t.m, ids);
    await t.settle();
    return t;
  };

  it('reads no file before the folder is watched (an edit in between would be lost)', async () => {
    const t = setup({ 'a.material.json': json('a') });
    const end = watchMaterials(t.m);
    syncMaterials(t.m, ['a']);
    await t.settle();
    expect(t.loads).toEqual([]);
    expect(pendingMaterials(t.m, ['a'])).toEqual(['a.material.json']);
    t.watching()!.onFiles([]);
    await t.settle();
    expect(t.loads).toEqual(['a.material.json']);
    end();
    expect(t.watching()).toBeUndefined();
  });

  it('a folder that cannot be watched is still read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const t = setup({ 'a.material.json': json('a', { values: { metallic: 1 } }) });
    watchMaterials(t.m);
    t.watching()!.onError!('too many');
    syncMaterials(t.m, ['a']);
    await t.settle();
    expect(t.of('a').values).toEqual({ metallic: 1 });
    expect(warn).toHaveBeenCalledWith('[material] materials/ is not watched: too many');
    warn.mockRestore();
  });

  it('a missing material, its missing shader and a missing default are picked up when created', async () => {
    const t = await watched({}, ['a', 'default']);
    expect(t.messages('materials/a.material.json')).toHaveLength(1);
    t.add('unused.material.json', json('unused'));
    t.add('a.material.json', json('a', { shader: 's.glsl' }));
    await t.settle();
    expect(t.messages('materials/a.material.json')).toEqual([]);
    expect(t.messages('material.s')).toEqual(['cannot load materials/s.glsl: no such file']);
    t.add('s.glsl', STRIPES);
    t.add('default.material.json', json('default', { values: { roughness: 0.9 } }));
    await t.settle();
    expect(t.of('a').values?.user?.get('width')).toBe(0.5);
    expect(t.messages('material.s')).toEqual([]);
    expect(t.of('default').values).toEqual({ roughness: 0.9 });
    expect(statsMaterials(t.m).materials.map((m) => m.id)).toEqual(['a', 'default']);
  });

  it('a deleted material keeps its last version with one diagnostic, until it comes back', async () => {
    const t = await watched({ 'a.material.json': json('a', { values: { metallic: 1 } }) }, ['a']);
    t.remove('a.material.json');
    await t.settle();
    syncMaterials(t.m, ['a']);
    await t.settle();
    expect(t.of('a').values).toEqual({ metallic: 1 });
    expect(t.log).toEqual([['materials/a.material.json', GONE]]);
    // used anew: read again, still gone, the same words
    syncMaterials(t.m, []);
    syncMaterials(t.m, ['a']);
    await t.settle();
    expect(t.log).toHaveLength(1);
    t.add('a.material.json', json('a', { values: { metallic: 0.5 } }));
    await t.settle();
    expect(t.of('a').values).toEqual({ metallic: 0.5 });
    expect(t.messages('materials/a.material.json')).toEqual([]);
  });

  it('default: silent while the built-in look is drawn, reported when its last version is', async () => {
    const t = await watched({ 'default.material.json': '{' }, ['default']);
    t.remove('default.material.json');
    await t.settle();
    expect(t.messages('materials/default.material.json')).toEqual([]);
    expect(t.of('default').values).toBeNull();
    t.add('default.material.json', json('default', { values: { metallic: 1 } }));
    await t.settle();
    t.remove('default.material.json');
    await t.settle();
    expect(t.of('default').values).toEqual({ metallic: 1 });
    expect(t.messages('materials/default.material.json')).toEqual([GONE]);
  });

  it('a deleted shader keeps its pipeline with one diagnostic; the same file back clears it', async () => {
    const t = await watched(
      { 'a.material.json': json('a', { shader: 's.glsl' }), 's.glsl': STRIPES },
      ['a'],
    );
    const pipeline = t.m.source.pipeline('s.glsl', t.gpu.device!);
    t.remove('s.glsl');
    await t.settle();
    expect(t.m.source.pipeline('s.glsl', t.gpu.device!)).toBe(pipeline);
    expect(t.of('a').values?.user?.get('width')).toBe(0.5);
    expect(t.log).toEqual([['material.s', GONE]]);
    t.add('s.glsl', STRIPES);
    await t.settle();
    expect(t.messages('material.s')).toEqual([]);
    expect(statsMaterials(t.m).builds).toBe(1);
    // deleted again: said again; an apply from the editor then owns the text
    t.remove('s.glsl');
    await t.settle();
    expect(t.log).toHaveLength(2);
    void applyMaterial(t.m, 'material.s', STRIPES);
    await t.settle();
    expect(t.messages('material.s')).toEqual([]);
  });

  it('deleted while its edit compiles: the diagnostic stays after the result', async () => {
    const t = await watched(
      { 'a.material.json': json('a', { shader: 's.glsl' }), 's.glsl': STRIPES },
      ['a'],
    );
    t.change('s.glsl', '// params: width=0.7');
    t.remove('s.glsl');
    await t.settle();
    expect(t.of('a').values?.user?.get('width')).toBe(0.7);
    expect(t.messages('material.s')).toEqual([GONE]);
  });

  it('a renamed shader: the diagnostic of the old name goes when the material names the new one', async () => {
    const t = await watched(
      { 'a.material.json': json('a', { shader: 's.glsl' }), 's.glsl': STRIPES },
      ['a'],
    );
    t.remove('s.glsl');
    t.add('t.glsl', STRIPES);
    await t.settle();
    expect(t.messages('material.s')).toEqual([GONE]);
    t.change('a.material.json', json('a', { shader: 't.glsl' }));
    await t.settle();
    expect(t.of('a').shader).toBe('t.glsl');
    expect(t.messages('material.s')).toEqual([]);
    // named again while it is gone: reported as a missing file
    t.change('a.material.json', json('a', { shader: 's.glsl' }));
    await t.settle();
    expect(t.messages('material.s')).toEqual(['cannot load materials/s.glsl: no such file']);
  });
});

describe('files whose name is not allowed (M2F)', () => {
  it('one diagnostic that says the rule, until the file is gone', () => {
    const t = setup({});
    watchMaterials(t.m);
    t.watching()!.onMisnamed!(['my skin.material.json', 'skin.json']);
    t.watching()!.onMisnamed!(['my skin.material.json', 'skin.json']);
    expect(t.log.map(([id]) => id)).toEqual([
      'materials/my skin.material.json',
      'materials/skin.json',
    ]);
    expect(t.log[0]![1]).toMatch(/is <name>\.glsl or <name>\.material\.json/);
    t.watching()!.onMisnamed!(['skin.json']);
    expect(t.messages('materials/my skin.material.json')).toEqual([]);
    expect(t.messages('materials/skin.json')).toHaveLength(1);
  });
});

describe('files the app wrote itself (M2d)', () => {
  it('read at once and listed at the next frame, whatever a listing under way says', async () => {
    const t = setup({ 's.glsl': STRIPES });
    watchMaterials(t.m);
    t.watching()!.onFiles([]);
    syncMaterials(t.m, ['late']);
    await Promise.resolve(); // the folder is being listed: `late` is not in it yet
    expect(stateMaterial(t.m, 'late').state).toBe('pending');
    const text = json('late', { shader: 's.glsl' });
    savedMaterialFile(t.m, 'late.material.json', text);
    savedMaterialFile(t.m, 'spare.material.json', json('spare'));
    await t.settle();
    expect(t.reports.at(-1)!.project).toEqual(['late', 'spare']);
    expect(t.of('late').shader).toBe('s.glsl');
    expect(stateMaterial(t.m, 'late')).toMatchObject({ state: 'ready', errors: [] });
    expect(stateMaterial(t.m, 'spare').state).toBe('unused');
    expect(t.messages('materials/late.material.json')).toEqual([]);
  });
});

describe('M4T: textures', () => {
  const run = async (files: Record<string, string>, images: Record<string, string>) => {
    const kit = textureKit(images);
    const t = setup(files, { images: kit });
    return { ...t, kit, set: (id: string) => t.of(id).textures ?? null };
  };
  const ids = (t: { compiled: CompileRequest[] }) => t.compiled.map((c) => c.fragmentId);

  it('no texture named: the folder is not read and the shader is compiled as before', async () => {
    const t = await run(
      { 'a.material.json': json('a', { shader: 's.glsl' }), 's.glsl': STRIPES },
      { 'x.png': '4x4' },
    );
    syncMaterials(t.m, ['a']);
    await t.settle();
    expect(t.m.textures!.asked).toBe(false);
    expect(t.set('a')).toBeNull();
    expect(ids(t)).toEqual(['material.s']);
  });

  it('a built-in slot: loaded once for all, `uvScale` a value; the material waits for its image', async () => {
    const t = await run(
      {
        'a.material.json': json('a', { textures: { color: 'x.png' }, values: { uvScale: [2, 2] } }),
        'b.material.json': json('b', { textures: { color: 'x.png', metallic: 'x.png' } }),
      },
      { 'x.png': '4x4' },
    );
    syncMaterials(t.m, ['a', 'b']);
    expect(t.m.source.waiting('a')).toBe(true);
    frameMaterials(t.m);
    // (the file is read; its image is not asked for before the next frame)
    await new Promise((r) => setTimeout(r, 0));
    frameMaterials(t.m);
    expect(pendingMaterials(t.m, ['a'])).toEqual(['x.png']);
    expect(t.m.source.waiting('a')).toBe(true);
    await t.settle();
    expect(pendingMaterials(t.m, ['a', 'b'])).toEqual([]);
    expect(t.m.source.waiting('a')).toBe(false);
    expect([t.set('a')!.mask, t.set('b')!.mask]).toEqual([1, 9]);
    expect(t.set('a')!.images[0]).toBe(t.set('b')!.images[0]);
    expect(t.of('a').values).toEqual({ uvScale: [2, 2] });
    expect(t.kit.live.size).toBe(2);
    expect(t.log).toEqual([]);
    // nothing changes: neither does the revision
    const { revision } = t.m;
    await t.settle();
    expect(t.m.revision).toBe(revision);
  });

  it('a replaced image is drawn; a broken one keeps the last and is reported at the material', async () => {
    const t = await run(
      { 'a.material.json': json('a', { textures: { color: 'x.png' } }) },
      { 'x.png': '4x4', 'bad.png': 'broken' },
    );
    syncMaterials(t.m, ['a']);
    await t.settle();
    const first = t.set('a')!;
    t.kit.put('x.png', '8x8');
    await t.settle();
    const second = t.set('a')!;
    expect(second.key).not.toBe(first.key);
    t.kit.put('x.png', 'broken');
    await t.settle();
    expect(t.set('a')).toBe(second);
    expect(t.messages('materials/a.material.json')).toEqual([
      'textures.color: textures/x.png is not an image that can be read: its last version is used',
    ]);
    // another file that is no image: the one that is drawn stays, however long
    t.change('a.material.json', json('a', { textures: { color: 'bad.png' } }));
    await t.settle();
    t.advance(60_000);
    await t.settle();
    expect(t.set('a')!.key).toBe(second.key);
    expect(t.kit.live.size).toBe(1);
    t.change('a.material.json', json('a'));
    await t.settle();
    expect(t.set('a')).toBeNull();
    expect(t.messages('materials/a.material.json')).toEqual([]);
  });

  it('M4X: what an export needs: the materials that name a built-in image, and the images that are none', async () => {
    const t = await run(
      {
        'a.material.json': json('a', { textures: { color: 'bad.png', metallic: 'gone.png' } }),
        'b.material.json': json('b', { textures: { color: 'x.png' } }),
        'c.material.json': json('c', { textures: { normal: 'x.png' } }),
      },
      { 'x.png': '4x4', 'bad.png': 'broken' },
    );
    syncMaterials(t.m, ['a', 'b', 'c']);
    await t.settle();
    // by the file, not by what is loaded
    expect(['a', 'b', 'c', 'nope'].map((id) => t.m.source.imaged(id))).toEqual([
      ...[true, true, true, false],
    ]);
    expect(unreadableImages(t.m)).toEqual([
      { material: 'a', file: 'textures/bad.png', message: 'is not an image that can be read' },
      { material: 'a', file: 'textures/gone.png', message: 'file not found in the project' },
    ]);
  });

  it('M4U: the editor is told that an image broke, and that it is whole again', async () => {
    const t = await run(
      { 'a.material.json': json('a', { textures: { color: 'x.png' } }) },
      { 'x.png': '4x4' },
    );
    const told = () => t.m.told.includes('x.png is not an image');
    syncMaterials(t.m, ['a']);
    await t.settle();
    expect(told()).toBe(false);
    t.kit.put('x.png', 'broken');
    await t.settle();
    expect(told()).toBe(true);
    t.kit.put('x.png', '8x8');
    await t.settle();
    expect(told()).toBe(false);
  });

  it('a shader gets the textured variant while a material gives it a built-in texture', async () => {
    const t = await run(
      {
        'a.material.json': json('a', { shader: 's.glsl' }),
        'b.material.json': json('b', { shader: 's.glsl', textures: { color: 'x.png' } }),
        's.glsl': STRIPES,
      },
      { 'x.png': '4x4' },
    );
    syncMaterials(t.m, ['a']);
    await t.settle();
    syncMaterials(t.m, ['a', 'b']);
    await t.settle();
    expect(ids(t)).toEqual(['material.s', 'tex:material.s']);
    expect(isOldVariant(t.m, 'material.s')).toBe(true);
    expect(isOldVariant(t.m, 'tex:material.s')).toBe(false);
    expect(stateMaterial(t.m, 'b').state).toBe('ready');
    syncMaterials(t.m, ['a']);
    await t.settle();
    expect(ids(t).slice(2)).toEqual(['material.s']);
  });

  describe('M4F2: the variant is known once every material was read', () => {
    const FILES = {
      'a.material.json': json('a', { shader: 's.glsl' }),
      'b.material.json': json('b', { shader: 's.glsl', textures: { color: 'x.png' } }),
      's.glsl': STRIPES,
    };
    const slowly = async (files: Record<string, string>, file: string) => {
      const t = await run(files, { 'x.png': '4x4' });
      let arrive = () => {};
      t.slow.set(file, new Promise((r) => (arrive = r)));
      return { ...t, arrive: () => arrive() };
    };

    it('the material with the image comes last: the other variant is never asked for', async () => {
      const t = await slowly(FILES, 'b.material.json');
      syncMaterials(t.m, ['a', 'b']);
      await t.settle();
      expect(ids(t)).toEqual([]);
      expect(t.m.source.waiting('a')).toBe(true);
      expect(pendingMaterials(t.m, ['a', 'b'])).toEqual(['b.material.json', 's.glsl']);
      t.arrive();
      await t.settle();
      expect(ids(t)).toEqual(['tex:material.s']);
      expect(pendingMaterials(t.m, ['a', 'b'])).toEqual([]);
    });

    it('named while the GLSL file is still being read: the same', async () => {
      const t = await slowly(FILES, 's.glsl');
      let arriveB = () => {};
      t.slow.set('b.material.json', new Promise((r) => (arriveB = r)));
      syncMaterials(t.m, ['a']);
      await t.settle();
      syncMaterials(t.m, ['a', 'b']);
      t.arrive();
      await t.settle();
      expect(ids(t)).toEqual([]);
      arriveB();
      await t.settle();
      expect(ids(t)).toEqual(['tex:material.s']);
    });

    it('both arrive between two frames: the same', async () => {
      const t = await slowly(FILES, 's.glsl');
      syncMaterials(t.m, ['a']);
      await t.settle();
      syncMaterials(t.m, ['a', 'b']);
      await new Promise((r) => setTimeout(r, 0));
      t.arrive();
      await new Promise((r) => setTimeout(r, 0));
      await t.settle();
      expect(ids(t)).toEqual(['tex:material.s']);
    });

    it('one that is missing, broken, cannot be read or is no longer used holds nothing up', async () => {
      const t = await slowly(
        { ...FILES, 'bad.material.json': '{', 'busy.material.json': json('busy') },
        'b.material.json',
      );
      t.unreadable.add('busy.material.json');
      syncMaterials(t.m, ['a', 'gone', 'bad', 'busy']);
      await t.settle();
      expect(ids(t)).toEqual(['material.s']);
      const u = await slowly(FILES, 'b.material.json');
      syncMaterials(u.m, ['a', 'b']);
      await u.settle();
      syncMaterials(u.m, ['a']);
      await u.settle();
      expect(ids(u)).toEqual(['material.s']);
    });

    it('once a file has its variant, an edit of it does not wait for a material read later', async () => {
      const t = await slowly(FILES, 'b.material.json');
      syncMaterials(t.m, ['a']);
      await t.settle();
      syncMaterials(t.m, ['a', 'b']);
      t.change('s.glsl', `${STRIPES} edited`);
      t.change('a.material.json', json('a', { shader: 's.glsl', values: { width: 3 } }));
      await t.settle();
      expect(ids(t)).toEqual(['material.s', 'material.s']);
      expect(t.of('a').values?.user?.get('width')).toBe(3);
      t.arrive();
      await t.settle();
      expect(ids(t).slice(2)).toEqual(['tex:material.s']);
    });
  });

  it('a shader that reads vUv or declares a texture is compiled textured; other names are reported', async () => {
    const t = await run(
      {
        'a.material.json': json('a', { shader: 'uv.glsl' }),
        'b.material.json': json('b', {
          shader: 'mask.glsl',
          textures: { mask: 'x.png', nope: 'x.png' },
        }),
        'uv.glsl': '// vUv',
        'mask.glsl': '/* "textures": {"mask"} */',
      },
      { 'x.png': '4x4' },
    );
    syncMaterials(t.m, ['a', 'b']);
    await t.settle();
    expect(ids(t).sort()).toEqual(['tex:material.mask', 'tex:material.uv']);
    expect(t.set('b')!.mask).toBe(0);
    expect(t.set('b')!.images[4]).not.toBeNull();
    expect(t.messages('materials/b.material.json')).toEqual([
      'textures.nope: the material has no such texture (this one is ignored)',
    ]);
  });
});
