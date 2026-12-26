import { describe, expect, it } from 'vitest';
import { defaultScene, serializeSceneFile } from '@render-riff/scene';
import { FREE_PARTICLES_VFX, loadCustomModules, type CompiledVfxModule } from '@render-riff/vfx';
import { loadShaderCompiler } from '@render-riff/shader-compiler-wasm';
import { shaderKey } from '../../desktop/src/shared/export/shader-table';
import type { FetchLike } from './export-folder';
import { folderTextures } from './folder-images';
import { loadExport, loadManifest } from './load-export';

const manifest = {
  format: 'render-riff.export',
  version: 1,
  profile: 'webgpu-player',
  scene: 'main',
  files: [{ path: 'timelines/intro.timeline.json', kind: 'timeline', hash: 'h', bytes: 1 }],
  report: { notes: [] },
};

function folder(files: Record<string, unknown>): FetchLike {
  return async (url) => {
    const path = decodeURIComponent(url.replace(/^\.\//, ''));
    if (!(path in files))
      return {
        ...{ ok: false, status: 404, text: async () => '' },
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    const v = files[path];
    return {
      ok: true,
      status: 200,
      text: async () => (typeof v === 'string' ? v : JSON.stringify(v)),
      arrayBuffer: async () => (v as Uint8Array<ArrayBuffer>).slice().buffer,
    };
  };
}

async function load(files: Record<string, unknown>) {
  const f = folder(files);
  const m = await loadManifest('./', f);
  if (!m.ok) return m;
  return loadExport('./', m.manifest, f);
}

describe('loadExport', () => {
  const good = {
    'export.json': manifest,
    'scenes/main.scene.json': defaultScene(),
    'timelines/intro.timeline.json': '{',
    'shaders.json': { table: {}, problems: [] },
  };
  it('reads the scene, the timelines (a bad one kept as bad) and the table', async () => {
    const r = await load(good);
    expect(r.ok).toBe(true);
    if (!r.ok || !('loaded' in r)) return;
    expect(r.loaded.scene.entities.length).toBe(defaultScene().entities.length);
    expect(r.loaded.timelines).toMatchObject([{ name: 'intro', status: 'bad' }]);
    expect(r.loaded.table).toEqual({});
  });
  it('M4X: reads every image before the start; one that is not there is a failure naming it', async () => {
    const image = { path: 'textures/w.png', kind: 'texture', hash: 'h', bytes: 3 };
    const files = {
      ...good,
      'export.json': { ...manifest, files: [...manifest.files, image] },
    };
    const bytes = new Uint8Array([1, 2, 255]);
    const r = await load({ ...files, 'textures/w.png': bytes });
    if (!r.ok || !('loaded' in r)) throw new Error('not loaded');
    const api = folderTextures(r.loaded.images);
    expect((await api.files()).files).toEqual([{ file: 'w.png', bytes: 3, mtimeMs: 0 }]);
    expect((await api.read('w.png')).data).toEqual(bytes);
    await expect(api.read('x.png')).rejects.toThrow('textures/x.png');
    await expect(api.importFiles(['/a.png'])).rejects.toThrow('cannot import');
    expect(await load(files)).toEqual({
      ok: false,
      error: { failure: { kind: 'fetch', path: 'textures/w.png', status: 404 } },
    });
  });
  it('F6-8: reads the scene file as the project keeps it (the envelope)', async () => {
    const r = await load({
      ...good,
      'scenes/main.scene.json': serializeSceneFile(defaultScene()),
    });
    expect(r.ok).toBe(true);
    if (!r.ok || !('loaded' in r)) return;
    expect(r.loaded.scene.entities.length).toBe(defaultScene().entities.length);
  });
  it('a missing file is a fetch failure naming the path', async () => {
    const rest: Record<string, unknown> = { ...good };
    delete rest['shaders.json'];
    expect(await load(rest)).toEqual({
      ok: false,
      error: { failure: { kind: 'fetch', path: 'shaders.json', status: 404 } },
    });
    expect(await load({})).toEqual({
      ok: false,
      error: { failure: { kind: 'fetch', path: 'export.json', status: 404 } },
    });
  });
  it('FU4: reads the exported free-particles effect without a compile; a bad one is a problem', async () => {
    const path = 'vfx/freeParticles.vfx.json';
    const withFile = {
      ...good,
      'export.json': {
        ...manifest,
        files: [...manifest.files, { path, kind: 'effect', hash: 'h', bytes: 1 }],
      },
    };
    const freeOf = async (files: Record<string, unknown>) => {
      const r = await load(files);
      if (!r.ok || !('loaded' in r)) throw new Error('not loaded');
      return r.loaded.freeEffect;
    };
    expect(await freeOf(good)).toBeNull(); // not exported: the shipped effect
    const edited = structuredClone(FREE_PARTICLES_VFX) as unknown as {
      render: { module: string; params?: Record<string, unknown> }[];
    };
    edited.render.find((m) => m.module === 'OutputFreePoint')!.params = { slowR: 0.25 };
    expect(await freeOf({ ...withFile, [path]: edited })).toMatchObject({
      def: { render: [{ module: 'OutputFreePoint', params: { slowR: 0.25 } }] },
    });
    expect(await freeOf({ ...withFile, [path]: '{' })).toEqual({
      problem: expect.stringContaining(`${path} is not JSON`),
    });
    expect(await freeOf({ ...withFile, [path]: { ...edited, render: [] } })).toEqual({
      problem: expect.stringContaining(path),
    });
    // listed but not in the folder
    expect(await load(withFile)).toEqual({
      ok: false,
      error: { failure: { kind: 'fetch', path, status: 404 } },
    });
  });
  it('VX1c: its other module files and expressions come from the folder and the table', async () => {
    const path = 'vfx/freeParticles.vfx.json';
    const MARK = `/* rr-module
{ "doc": "Mark.", "reads": ["particle.velocity"], "writes": ["particle.velocity"],
  "params": { "amount": {"type": "float", "default": 1, "doc": "Mark."} } }
*/
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime, float amount) {
    particle.velocity.w = amount;
}
`;
    const doc = structuredClone(FREE_PARTICLES_VFX) as unknown as { update: object[] };
    doc.update.push(
      { id: 'gain', module: 'Value', params: { value: 2 } },
      { id: 'mark', module: 'mark.glsl', params: { amount: { expr: 'local.gain * 3.0' } } },
    );
    const sc = loadShaderCompiler();
    const table: Record<string, unknown> = {};
    const compile = async (id: string, code: string) => {
      const vfxModule = sc.compileVfxModule(id, code);
      const fragmentId = `vfxModule:${id}`;
      table[await shaderKey({ fragmentId, code })] = { text: vfxModule.wgsl, map: [], vfxModule };
      return vfxModule as unknown as CompiledVfxModule;
    };
    await loadCustomModules(
      doc,
      async (f) => (f === 'mark.glsl' ? MARK : ''),
      async (id, code) =>
        id === 'acceleration' ? ({ ok: false, diagnostics: [] } as never) : compile(id, code),
    );
    const freeOf = async (shaders: Record<string, unknown>) => {
      const r = await load({
        ...good,
        'export.json': { ...manifest, files: [{ path, kind: 'effect', hash: 'h', bytes: 1 }] },
        'shaders.json': { table: shaders, problems: [] },
        'vfx/mark.glsl': MARK,
        [path]: doc,
      });
      if (!r.ok || !('loaded' in r)) throw new Error('not loaded');
      return r.loaded.freeEffect!;
    };
    const run = await freeOf(table);
    if ('problem' in run) throw new Error(run.problem);
    expect([...run.modules.keys()].sort()).toEqual(['acceleration', 'mark', 'mark.amount']);
    expect(run.modules.get('acceleration')!.compiled.ok).toBe(true);
    expect(await freeOf({})).toEqual({
      problem: expect.stringContaining('vfxExpr/xp_mark_amount'),
    });
  });
  it('an invalid scene names its file', async () => {
    const r = await load({ ...good, 'scenes/main.scene.json': { nope: 1 } });
    expect(!r.ok && r.error).toMatchObject({
      text: expect.stringMatching(/^scenes\/main\.scene\.json: /),
    });
  });
});
