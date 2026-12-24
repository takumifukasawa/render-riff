// M2F: what a mesh is drawn with, frame by frame, while the material it names is read and compiled:
// the running materials (real shader compiler, fake GPU, a folder in memory whose reads and compiles
// end when the test says so) and the instance packer, in the order of a host frame.
import { existsSync } from 'node:fs';
import { sceneMaterialIds, type Entity } from '@render-riff/scene';
import { rot, testEntity } from '@render-riff/scene/src/test-builders';
import { loadShaderCompiler, wasmEntryPath } from '@render-riff/shader-compiler-wasm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  compileWith,
  createDocDisk,
  fakeDevice,
  GPU_GLOBALS,
} from '../api/output/testing/shader-docs-kit';
import {
  createMeshInstances,
  MESH_INSTANCE_FLOATS,
  MESH_MATERIAL_FLOATS,
  syncMeshInstances,
} from '../stage3/scene/mesh-instances';
import {
  addedMaterialFile,
  changedMaterialFile,
  createMaterials,
  frameMaterials,
  MAX_MATERIAL_SLOTS,
  pendingMaterials,
  removedMaterialFile,
  statsMaterials,
  syncMaterials,
} from './material-files';

const shader = (param: string, type = 'float', value: unknown = 0) => `/* rr-material
{"params": {"${param}": {"type": "${type}", "default": ${JSON.stringify(value)}, "doc": ""}}}
*/
Surface surface(Surface s, ${type} ${param}) { return s; }
`;
const json = (id: string, rest: Record<string, unknown> = {}) =>
  JSON.stringify({ version: 1, id, ...rest });
const mesh = (id: string, data: Record<string, unknown>, x = Number(id)): Entity =>
  testEntity({
    id,
    name: id,
    transform: { t: [x, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'mesh',
    sub: 'cube',
    data,
  });

let sc: ReturnType<typeof loadShaderCompiler>;
beforeAll(() => {
  if (!existsSync(wasmEntryPath)) throw new Error('build the wasm first: npm run build:wasm');
  for (const [name, v] of Object.entries(GPU_GLOBALS)) vi.stubGlobal(name, v);
  sc = loadShaderCompiler(wasmEntryPath);
});

/** A gate: what passes it waits while it is closed. */
function createGate() {
  let open = Promise.resolve();
  let release = () => {};
  return {
    pass: () => open,
    close: () => void (open = new Promise((r) => (release = r))),
    open: () => release(),
  };
}

const layer = (entities: Entity[]) => ({ version: 2, entities }) as never;

function setup(files: Record<string, string>) {
  const { disk, sketch } = createDocDisk(files);
  const reads = createGate();
  const compiles = createGate();
  const compile = compileWith(sc);
  const device = fakeDevice();
  const m = createMaterials({
    device: () => device,
    acquire: async () => device,
    compile: async (req) => {
      await compiles.pass();
      return compile(req);
    },
    onDiagnostics: () => {},
    sketch: {
      ...sketch,
      load: async (...a) => {
        await reads.pass();
        return sketch.load(...a);
      },
    },
    ready: async () => {},
    hasSource: () => false,
    appliedText: () => undefined,
  });
  const warn = vi.fn();
  const instances = createMeshInstances(16, { warn });
  const src = { scene: layer([]), runtime: layer([]), revision: 0 };
  let list: Entity[] = [];
  let synced = 0;
  const place = (...entities: Entity[]) => {
    list = entities;
    src.scene = layer(entities);
    src.revision++;
  };
  /** One host frame; what the mesh at x = `id` is drawn with. */
  const frame = (id = 1) => {
    if (synced !== src.revision) {
      synced = src.revision;
      syncMaterials(m, sceneMaterialIds(list));
    }
    frameMaterials(m);
    syncMeshInstances(instances, src, m.source);
    return drawn(id);
  };
  const drawn = (id: number) => {
    for (let i = 0; i < instances.count; i++) {
      if (instances.data[i * MESH_INSTANCE_FLOATS + 12] !== id) continue;
      const file = instances.draws.find((d) => i >= d.first && i < d.first + d.count)!.shader;
      const o = i * MESH_MATERIAL_FLOATS;
      return {
        // what the mesh pass binds: the built-in pipeline while there is none
        shader: file !== null && m.source.pipeline(file, device) ? file : null,
        roughness: Math.round(instances.materials[o + 8]! * 100) / 100,
        user: Array.from(instances.materials.subarray(o + 12, o + 16)),
      };
    }
    return null;
  };
  /** `n` frames with everything that can end between them: each look that differs from the last. */
  const frames = async (n = 12, id = 1) => {
    const looks: ReturnType<typeof drawn>[] = [];
    for (let i = 0; i < n; i++) {
      const look = frame(id);
      if (JSON.stringify(look) !== JSON.stringify(looks.at(-1))) looks.push(look);
      await new Promise((r) => setTimeout(r, 0));
    }
    return looks;
  };
  return { m, disk, reads, compiles, instances, src, warn, place, frame, frames };
}

const FILES = {
  'old.material.json': json('old', { shader: 'old.glsl', values: { roughness: 0.2, width: 3 } }),
  'old.glsl': shader('width'),
  'new.material.json': json('new', { shader: 'new.glsl', values: { roughness: 0.9, tint: 7 } }),
  'new.glsl': shader('tint'),
  'plain.material.json': json('plain', { values: { roughness: 0.7 } }),
};
const OLD = { shader: 'old.glsl', roughness: 0.2, user: [3, 0, 0, 0] };
const NEW = { shader: 'new.glsl', roughness: 0.9, user: [7, 0, 0, 0] };
const PLAIN = { shader: null, roughness: 0.7, user: [0, 0, 0, 0] };
const BUILTIN = { shader: null, roughness: 0.5, user: [0, 0, 0, 0] };

/** Drawn with `old`, everything at rest. */
async function onOld(files: Record<string, string> = {}) {
  const t = setup({ ...FILES, ...files });
  t.place(mesh('1', { material: 'old' }));
  expect((await t.frames()).at(-1)).toEqual(OLD);
  return t;
}

describe('a mesh whose new material is not ready (M2F)', () => {
  it('keeps the old look while the file is read and while its shader compiles, then changes once', async () => {
    const t = await onOld();
    t.reads.close();
    t.compiles.close();
    t.place(mesh('1', { material: 'new' }));
    expect(await t.frames()).toEqual([OLD]);
    expect(pendingMaterials(t.m, ['new'])).toEqual(['new.material.json']);
    t.reads.open();
    expect(await t.frames()).toEqual([OLD]);
    expect(pendingMaterials(t.m, ['new'])).toEqual(['new.glsl']);
    t.compiles.open();
    expect(await t.frames()).toEqual([OLD, NEW]);
    expect(pendingMaterials(t.m, ['new'])).toEqual([]);
  });

  it('a renamed material file: the old one is deleted, the look stays', async () => {
    const t = await onOld();
    const text = json('veil', { shader: 'old.glsl', values: { roughness: 0.2, width: 3 } });
    t.disk.delete('old.material.json');
    t.disk.set('veil.material.json', text);
    t.reads.close();
    removedMaterialFile(t.m, 'old.material.json');
    addedMaterialFile(t.m, 'veil.material.json', text);
    expect(await t.frames()).toEqual([OLD]);
    t.place(mesh('1', { material: 'veil' }));
    expect(await t.frames()).toEqual([OLD]);
    t.reads.open();
    expect(await t.frames()).toEqual([OLD]);
    expect(t.instances.draws[0]!.shader).toBe('old.glsl');
  });

  it('a renamed GLSL file: the material keeps its last good shader until the new name compiled', async () => {
    const t = await onOld();
    const glsl = FILES['old.glsl'];
    t.compiles.close();
    t.disk.delete('old.glsl');
    t.disk.set('veil.glsl', glsl);
    removedMaterialFile(t.m, 'old.glsl');
    addedMaterialFile(t.m, 'veil.glsl', glsl);
    const text = json('old', { shader: 'veil.glsl', values: { roughness: 0.2, width: 3 } });
    t.disk.set('old.material.json', text);
    changedMaterialFile(t.m, 'old.material.json', text);
    expect(await t.frames()).toEqual([OLD]);
    t.compiles.open();
    expect(await t.frames()).toEqual([OLD, { ...OLD, shader: 'veil.glsl' }]);
  });

  it('a mesh that had no look before stays as it was: built-in until the material is there', async () => {
    const t = await onOld();
    t.compiles.close();
    t.place(mesh('1', { material: 'old' }), mesh('2', { material: 'new' }));
    const looks = await t.frames(12, 2);
    expect(looks.every((x) => x!.shader === null)).toBe(true);
    // removed and added again while it loads: the entity is a new one
    t.place(mesh('2', { material: 'old' }));
    expect(await t.frames(3, 2)).toEqual([OLD]);
    t.place();
    t.frame();
    t.place(mesh('2', { material: 'new' }));
    expect((await t.frames(3, 2)).every((x) => x!.shader === null)).toBe(true);
    t.compiles.open();
    expect((await t.frames(12, 2)).at(-1)).toEqual(NEW);
  });

  it('missing, not JSON, or a shader that does not compile: the rule for that applies then', async () => {
    const t = await onOld({
      'bad.material.json': '{',
      'broken.material.json': json('broken', { shader: 'broken.glsl', values: { roughness: 0.6 } }),
      'broken.glsl': 'Surface surface(Surface s) { return nope; }',
      'lost.material.json': json('lost', { shader: 'lost.glsl' }),
    });
    for (const [id, look] of [
      ['gone', BUILTIN],
      ['bad', BUILTIN],
      ['broken', { ...BUILTIN, roughness: 0.6 }],
      ['lost', BUILTIN],
    ] as const) {
      t.reads.close();
      t.place(mesh('1', { material: id }));
      // the folder's list is enough to know that `gone` is missing
      expect(await t.frames(4), id).toEqual(id === 'gone' ? [OLD, BUILTIN] : [OLD]);
      t.reads.open();
      expect((await t.frames()).at(-1), id).toEqual(look);
      t.place(mesh('1', { material: 'old' }));
      expect(await t.frames(4), id).toEqual([OLD]);
    }
  });

  it('a material without a shader keeps the old look while it is read; from built-in too', async () => {
    const t = await onOld();
    t.place(mesh('1', { material: 'plain' }));
    expect(await t.frames()).toEqual([OLD, PLAIN]);
    t.compiles.close();
    t.place(mesh('1', { material: 'new' }));
    expect(await t.frames()).toEqual([PLAIN]);
    t.compiles.open();
    expect(await t.frames()).toEqual([PLAIN, NEW]);
  });

  it('undo before it is ready, and a third choice meanwhile: still the last look that was there', async () => {
    const t = await onOld();
    t.compiles.close();
    t.place(mesh('1', { material: 'new' }));
    expect(await t.frames()).toEqual([OLD]);
    t.place(mesh('1', { material: 'plain' }));
    expect(await t.frames()).toEqual([OLD, PLAIN]);
    t.place(mesh('1', { material: 'new' }));
    expect(await t.frames()).toEqual([PLAIN]);
    t.place(mesh('1', { material: 'old' }));
    expect(await t.frames()).toEqual([OLD]);
    t.compiles.open();
    expect(await t.frames()).toEqual([OLD]);
  });

  it("the entity's values of the new material are not packed into the old shader's record", async () => {
    const t = setup({
      ...FILES,
      'new.glsl': shader('width'), // the same name, another meaning
      'new.material.json': json('new', { shader: 'new.glsl' }),
      'vec.glsl': shader('width', 'vec3', [1, 1, 1]),
      'vec.material.json': json('vec', { shader: 'vec.glsl' }),
    });
    t.place(mesh('1', { material: 'old', params: { width: 4 } }));
    const own = { ...OLD, user: [4, 0, 0, 0] };
    expect((await t.frames()).at(-1)).toEqual(own);
    t.compiles.close();
    t.place(mesh('1', { material: 'new', params: { width: 9, roughness: 1 } }));
    expect(await t.frames()).toEqual([own]);
    t.place(mesh('1', { material: 'vec', params: { width: [5, 6, 7] } }));
    expect(await t.frames()).toEqual([own]);
    t.compiles.open();
    expect((await t.frames()).at(-1)).toEqual({
      shader: 'vec.glsl',
      roughness: 0.5,
      user: [5, 6, 7, 0],
    });
    expect(t.warn).not.toHaveBeenCalled();
  });

  it('it moves while it waits, and nothing stays of a mesh that is removed', async () => {
    const t = await onOld();
    t.compiles.close();
    t.place(mesh('1', { material: 'new' }, 5));
    expect(await t.frames(4, 5)).toEqual([OLD]);
    const looks = t.instances.looks;
    expect(looks.size).toBe(1);
    const [kept] = looks.values();
    t.src.revision++;
    t.frame();
    expect([...t.instances.looks.values()]).toEqual([kept]);
    expect([...t.instances.looks.values()][0]).toBe(kept);
    t.place();
    t.frame();
    expect(t.instances.looks.size).toBe(0);
    const rebuilds = t.instances.rebuilds;
    for (let i = 0; i < 5; i++) t.frame();
    expect(t.instances.rebuilds).toBe(rebuilds);
  });

  it('every GLSL slot taken: the one still drawn is not given to the new shader', async () => {
    const files: Record<string, string> = {};
    const ids = Array.from({ length: MAX_MATERIAL_SLOTS - 1 }, (_, i) => `m${i}`);
    for (const id of ids) {
      files[`${id}.material.json`] = json(id, { shader: `${id}.glsl` });
      files[`${id}.glsl`] = shader('width');
    }
    const t = await onOld(files); // `old` has the first slot
    for (const id of ids) {
      t.place(mesh('1', { material: id }));
      await t.frames(8);
    }
    expect(statsMaterials(t.m).files).toHaveLength(MAX_MATERIAL_SLOTS);
    t.place(mesh('1', { material: 'old' }));
    expect(await t.frames()).toEqual([OLD]);
    t.compiles.close();
    t.place(mesh('1', { material: 'new' }));
    expect(await t.frames()).toEqual([OLD]);
    t.compiles.open();
    expect(await t.frames()).toEqual([OLD, NEW]);
  });

  it('F4R: a material nobody loads is not waited for', async () => {
    const t = await onOld();
    // drawn, but never named to `syncMaterials`
    t.src.scene = layer([mesh('1', { material: 'new', params: { roughness: 1 } })]);
    t.src.revision++;
    const looks: unknown[] = [];
    for (let i = 0; i < 6; i++) {
      frameMaterials(t.m);
      syncMeshInstances(t.instances, t.src, t.m.source);
      looks.push([t.instances.draws[0]!.shader, t.instances.materials[8]]);
    }
    expect(looks[0]).toEqual(['old.glsl', expect.closeTo(0.2)]);
    expect(looks.at(-1)).toEqual([null, 1]);
    // named after all: it is read, and drawn
    syncMaterials(t.m, ['new']);
    for (let i = 0; i < 12; i++) {
      frameMaterials(t.m);
      syncMeshInstances(t.instances, t.src, t.m.source);
      await new Promise((r) => setTimeout(r, 0));
    }
    expect(t.instances.draws[0]!.shader).toBe('new.glsl');
  });

  it('F4R: another scene does not show the look of the one before, also for the same entity id', async () => {
    const t = await onOld();
    const src: typeof t.src & { name?: string } = t.src;
    src.name = 'one';
    t.src.revision++;
    t.frame();
    t.compiles.close();
    src.name = 'two';
    t.place(mesh('1', { material: 'new', params: { roughness: 1 } }));
    expect(await t.frames(4)).not.toContainEqual(OLD);
    t.compiles.open();
    expect((await t.frames()).at(-1)).toEqual({ ...NEW, roughness: 1 });
  });
});
