// M3a: the live params of the materials (`material.<id>.<param>`): the running materials (real
// shader compiler, fake GPU, a folder in memory) with the host's params, MIDI bindings, a timeline's
// param port and the instance packer, in the order of a host frame.
import { existsSync } from 'node:fs';
import {
  applyControlSlots,
  createControlBindings,
  resolveParam,
  type ParamValue,
} from '@render-riff/params';
import { BUILTIN_MATERIAL_VALUES, sceneMaterialIds, type Entity } from '@render-riff/scene';
import { rot, testEntity } from '@render-riff/scene/src/test-builders';
import { loadShaderCompiler, wasmEntryPath } from '@render-riff/shader-compiler-wasm';
import type { BoundTimeline, TimelineOutput } from '@render-riff/timeline';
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
  beginTimelineParams,
  commitTimelineParams,
  createTimelineParamPort,
  gatherTimelineParams,
  releaseTimelineParams,
} from './engine-service/timeline-params';
import {
  addedMaterialFile,
  changedMaterialFile,
  createMaterials,
  disposeMaterials,
  frameMaterials,
  removedMaterialFile,
  statsMaterials,
  syncMaterials,
} from './material-files';
import { dragFileParams, liveFileValues } from './file-param-sets';
import { renameMaterialLive, restartMaterials, resumeMaterialValue } from './material-live';
import { stateMaterial } from './material-state';
import { createPostParams } from './post-params';
import type { MaterialsReport } from './protocol/material-report';

/** `params`: name -> its declaration without `doc`. */
const shader = (params: Record<string, object>) => `/* rr-material
${JSON.stringify({ params: Object.fromEntries(Object.entries(params).map(([k, v]) => [k, { doc: '', ...v }])) })}
*/
Surface surface(Surface s${Object.entries(params)
  .map(([k, v]) => `, ${(v as { type: string }).type} ${k}`)
  .join('')}) { return s; }
`;
const WIDTH = { width: { type: 'float', default: 0, min: 0, max: 10 } };
const json = (id: string, rest: Record<string, unknown> = {}) =>
  JSON.stringify({ version: 1, id, ...rest });
const mesh = (id: string, data: Record<string, unknown>): Entity =>
  testEntity({
    id,
    name: id,
    transform: { t: [Number(id), 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'mesh',
    sub: 'cube',
    data,
  });
const layer = (entities: Entity[]) => ({ version: 2, entities }) as never;

let sc: ReturnType<typeof loadShaderCompiler>;
beforeAll(() => {
  if (!existsSync(wasmEntryPath)) throw new Error('build the wasm first: npm run build:wasm');
  for (const [name, v] of Object.entries(GPU_GLOBALS)) vi.stubGlobal(name, v);
  sc = loadShaderCompiler(wasmEntryPath);
});

function setup(files: Record<string, string>) {
  const { disk, sketch } = createDocDisk(files);
  const device = fakeDevice();
  const params = createPostParams();
  const reports: MaterialsReport[] = [];
  const gone: string[] = [];
  const compile = compileWith(sc);
  let hold: Promise<void> | null = null;
  const m = createMaterials({
    device: () => device,
    acquire: async () => device,
    compile: async (req) => {
      await hold;
      return compile(req);
    },
    onDiagnostics: () => {},
    sketch,
    ready: async () => {},
    hasSource: () => false,
    appliedText: () => undefined,
    onChange: (now) => void reports.push(now),
    params,
    onParamsGone: (ids) => void gone.push(...ids),
  });
  const instances = createMeshInstances(16, { warn: vi.fn() });
  const src = { scene: layer([]), runtime: layer([]), revision: 0 };
  let list: Entity[] = [];
  let synced = 0;
  const place = (...entities: Entity[]) => {
    list = entities;
    src.scene = layer(entities);
    src.revision++;
  };
  /** What a timeline writes between the materials' turn and the draw. */
  let timeline = () => {};
  /** One host frame; the look of the mesh at x = `id`. */
  const frame = (id = 1) => {
    if (synced !== src.revision) {
      synced = src.revision;
      syncMaterials(m, sceneMaterialIds(list));
    }
    frameMaterials(m);
    timeline();
    syncMeshInstances(instances, src, m.source);
    return drawn(id);
  };
  const round = (v: number) => Math.round(v * 100) / 100;
  const drawn = (id: number) => {
    for (let i = 0; i < instances.count; i++) {
      if (instances.data[i * MESH_INSTANCE_FLOATS + 12] !== id) continue;
      const o = i * MESH_MATERIAL_FLOATS;
      return {
        roughness: round(instances.materials[o + 8]!),
        user: Array.from(instances.materials.subarray(o + 12, o + 16), round),
      };
    }
    return null;
  };
  /** Frames until nothing is in flight: each look that differs from the last. */
  const settle = async (id = 1) => {
    const looks: ReturnType<typeof drawn>[] = [];
    for (let i = 0; i < 14; i++) {
      const look = frame(id);
      if (JSON.stringify(look) !== JSON.stringify(looks.at(-1))) looks.push(look);
      await new Promise((r) => setTimeout(r, 0));
    }
    return looks;
  };
  /** A param track of one number, evaluated in every frame. */
  const track = (id: string, value: () => number) => {
    const warned: string[] = [];
    const port = createTimelineParamPort(
      (x) => resolveParam(params.registry, x),
      () => params.files.revision, // as engine-service/timeline.ts
    );
    const bound = {
      fields: [{ target: 'param', field: id, tuple: false, liveOverride: false }],
    } as unknown as BoundTimeline;
    timeline = () => {
      beginTimelineParams(port);
      gatherTimelineParams(port, bound, {
        fields: [{ numbers: [value()], weights: [1], values: [null], written: [1] }],
      } as unknown as TimelineOutput);
      commitTimelineParams(port, (w) => void warned.push(w));
    };
    const stop = () => {
      timeline = () => {};
      releaseTimelineParams(port);
    };
    return { stop, warned };
  };
  return {
    m,
    params,
    reports,
    gone,
    instances,
    place,
    frame,
    settle,
    track,
    hold: () => {
      let release = () => {};
      hold = new Promise((r) => (release = r));
      return release;
    },
    set: (id: string, v: ParamValue) => params.set(`material.${id}`, v),
    value: (id: string) => params.values()[`material.${id}`],
    ids: () =>
      Object.keys(params.values())
        .filter((x) => x.startsWith('material.'))
        .map((x) => x.slice('material.'.length)),
    write: (file: string, text: string) => {
      const known = disk.has(file);
      disk.set(file, text);
      (known ? changedMaterialFile : addedMaterialFile)(m, file, text);
    },
    remove: (file: string) => {
      disk.delete(file);
      removedMaterialFile(m, file);
    },
  };
}

const FILES = {
  'a.material.json': json('a', { shader: 'a.glsl', values: { roughness: 0.2, width: 3 } }),
  'a.glsl': shader(WIDTH),
  'b.material.json': json('b', { shader: 'b.glsl', values: { roughness: 0.9 } }),
  'b.glsl': shader({ tint: { type: 'float', default: 7 } }),
};
const A = { roughness: 0.2, user: [3, 0, 0, 0] };
const B = { roughness: 0.9, user: [7, 0, 0, 0] };

describe('live params of the materials (M3a)', () => {
  it('a shader may not declare a param with the name of a built-in value', () => {
    expect(sc.fragmentTemplateLayout().materialReserved).toEqual([...BUILTIN_MATERIAL_VALUES]);
  });

  it('a MIDI slot moves the material; a mesh with its own value does not follow', async () => {
    const t = setup(FILES);
    t.place(mesh('1', { material: 'a' }), mesh('2', { material: 'a', params: { roughness: 0.4 } }));
    await t.settle();
    expect(t.frame()).toEqual(A);
    const midi = createControlBindings(t.params.registry, ['material.a.roughness'], [0]);
    applyControlSlots(midi, [0.75]);
    expect(t.frame(1)).toEqual({ ...A, roughness: 0.75 });
    expect(t.frame(2)).toEqual({ ...A, roughness: 0.4 });
    expect(t.set('a.width', 5)).toBe(true);
    expect(t.frame(1)!.user[0]).toBe(5);
    expect(t.frame(2)!.user[0]).toBe(5);
  });

  it('M3d: a CC drives the emissive intensity: file < live < the mesh`s own value', async () => {
    const values = { emissive: [1, 0.5, 0], emissiveIntensity: 2 };
    const t = setup({ 'a.material.json': json('a', { values }) });
    t.place(
      mesh('1', { material: 'a' }),
      mesh('2', { material: 'a', params: { emissiveIntensity: 0 } }),
    );
    await t.settle();
    const emissive = () => {
      t.frame();
      return [0, 1].map((i) => {
        const o = i * MESH_MATERIAL_FLOATS + 4;
        return Array.from(t.instances.materials.subarray(o, o + 4));
      });
    };
    const dark = [0, 0, 0, 0];
    expect(emissive()).toEqual([[2, 1, 0, 0], dark]);
    const midi = createControlBindings(t.params.registry, ['material.a.emissiveIntensity'], [0]);
    applyControlSlots(midi, [1]);
    expect(emissive()).toEqual([[10, 5, 0, 0], dark]);
    applyControlSlots(midi, [0]);
    expect(emissive()).toEqual([dark, dark]);
  });

  it('declarations: the built-in values, then the shader`s; a vec4 is four floats', async () => {
    const t = setup({
      'a.material.json': json('a', { shader: 'a.glsl', values: { box: [1, 2, 3, 4] } }),
      'a.glsl': shader({ ...WIDTH, box: { type: 'vec4', default: [0, 0, 0, 0] } }),
    });
    t.place(mesh('1', { material: 'a' }));
    await t.settle();
    const builtin = [
      'color',
      'roughness',
      'metallic',
      'emissive',
      'emissiveIntensity',
      'uvScale',
    ].map((x) => `a.${x}`);
    expect(t.ids()).toEqual([
      ...builtin,
      ...['a.width', 'a.box_x', 'a.box_y', 'a.box_z', 'a.box_w'],
    ]);
    const decl = (id: string) => resolveParam(t.params.registry, `material.a.${id}`)!.decl;
    expect(decl('color')).toMatchObject({ type: 'vec3', min: 0, max: 1, default: [0.8, 0.8, 0.8] });
    expect(decl('emissive')).toMatchObject({ type: 'vec3', min: 0 });
    for (const id of ['color', 'emissive']) expect(decl(id)).toHaveProperty('ui', 'color');
    expect(decl('emissive')).not.toHaveProperty('max');
    for (const id of ['roughness', 'metallic', 'width']) expect(decl(id).midi).toBe(true);
    expect(decl('emissiveIntensity')).toMatchObject({
      ...{ type: 'float', min: 0, max: 10, default: 1, midi: true },
    });
    t.set('a.box_z', 9);
    t.frame();
    expect(t.m.source.of('a').values!.user!.get('box')).toEqual([1, 2, 9, 4]);
    t.set('a.color', [1, 0, 0]);
    expect(t.m.source.of('a').values!.color).toEqual([1, 0, 0]);
  });

  it('a live change builds no pipeline, tells nobody, keeps nobody waiting, and packs once', async () => {
    const t = setup(FILES);
    t.place(mesh('1', { material: 'a' }));
    await t.settle();
    const { builds } = statsMaterials(t.m);
    const told = t.reports.length;
    const { rebuilds } = t.instances;
    for (let i = 1; i <= 5; i++) {
      t.set('a.roughness', i / 10);
      t.set('a.metallic', i / 10);
      expect(stateMaterial(t.m, 'a').state).toBe('ready');
      t.frame();
      t.frame();
    }
    expect(t.instances.rebuilds).toBe(rebuilds + 5);
    expect(statsMaterials(t.m).builds).toBe(builds);
    // the next report (another material comes in) has the file's values
    expect(t.reports).toHaveLength(told);
    t.place(mesh('1', { material: 'a' }), mesh('2', { material: 'b' }));
    await t.settle();
    const a = t.reports.at(-1)!.materials.find((x) => x.id === 'a')!;
    expect(a.values).toEqual({ roughness: 0.2, width: 3 });
  });

  it('used, unused, used: the live values and a timeline`s hold stay, whoever takes the shader slots', async () => {
    const t = setup(FILES);
    t.place(mesh('1', { material: 'a' }));
    await t.settle();
    t.set('a.roughness', 0.6);
    const track = t.track('material.a.width', () => 8);
    expect(t.frame()).toEqual({ roughness: 0.6, user: [8, 0, 0, 0] });
    t.place(mesh('1', { material: 'b' }));
    const looks = await t.settle();
    // while `b` compiles the mesh keeps the look it had, live values included
    expect(looks).toEqual([{ roughness: 0.6, user: [8, 0, 0, 0] }, B]);
    // the slot of `a.glsl` is given to nobody's shader here: as if another one had taken it
    t.m.params.delete('a.glsl');
    t.m.dirty = true;
    await t.settle();
    expect(t.value('a.width')).toBe(8);
    expect(t.gone).toEqual([]);
    t.place(mesh('1', { material: 'a' }));
    await t.settle();
    expect(track.warned).toEqual([]);
    expect(t.value('a.roughness')).toBe(0.6);
    track.stop();
    expect(t.value('a.width')).toBe(3);
  });

  it('nothing shows a file`s value while a new material loads', async () => {
    const t = setup(FILES);
    t.place(mesh('1', { material: 'a' }));
    await t.settle();
    t.set('a.roughness', 0.6);
    const release = t.hold();
    t.place(mesh('1', { material: 'b' }));
    expect(await t.settle()).toEqual([{ ...A, roughness: 0.6 }]);
    t.set('a.roughness', 0.5); // it still follows
    expect(t.frame()).toEqual({ ...A, roughness: 0.5 });
    release();
    expect(await t.settle()).toEqual([{ ...A, roughness: 0.5 }, B]);
  });

  it('an edit of the file writes only the params it changed; also while a timeline holds one', async () => {
    const t = setup(FILES);
    t.place(mesh('1', { material: 'a' }));
    await t.settle();
    t.set('a.roughness', 0.6);
    t.set('a.metallic', 0.5);
    const file = (values: object) => json('a', { shader: 'a.glsl', values });
    t.write('a.material.json', file({ roughness: 0.2, metallic: 0.1, width: 3 }));
    t.frame();
    expect([t.value('a.roughness'), t.value('a.metallic')]).toEqual([0.6, 0.1]);
    const track = t.track('material.a.width', () => 8);
    t.frame();
    t.write('a.material.json', file({ roughness: 0.2, metallic: 0.1, width: 4 }));
    frameMaterials(t.m);
    expect(t.value('a.width')).toBe(8); // no frame shows the file's
    expect(t.frame()!.user[0]).toBe(8);
    track.stop();
    expect(t.frame()!.user[0]).toBe(4);
  });

  it('MT1: the save of one drag arrives during the next: the meshes keep the dragged value', async () => {
    const t = setup(FILES);
    t.place(mesh('1', { material: 'a' }));
    await t.settle();
    const drag = (on: boolean) =>
      dragFileParams(t.params.files, ['material.a.roughness', 'material.a.width'], on);
    const save = (roughness: number, width: number) =>
      t.write('a.material.json', json('a', { shader: 'a.glsl', values: { roughness, width } }));
    drag(true);
    t.set('a.roughness', 0.6);
    t.set('a.width', 5);
    save(0.5, 4); // what the drag before left
    expect(t.frame()).toEqual({ roughness: 0.6, user: [5, 0, 0, 0] });
    save(0.6, 5);
    expect(t.frame()).toEqual({ roughness: 0.6, user: [5, 0, 0, 0] });
    drag(false);
    expect(t.frame()).toEqual({ roughness: 0.6, user: [5, 0, 0, 0] });
    // nothing is dragged: an edit outside the app counts, over a live value too
    t.set('a.width', 9);
    save(0.3, 2);
    expect(t.frame()).toEqual({ roughness: 0.3, user: [2, 0, 0, 0] });
  });

  it('a removed declared param goes once; its MIDI slot warns once and works when it is back', async () => {
    const t = setup(FILES);
    t.place(mesh('1', { material: 'a' }));
    await t.settle();
    const warn = vi.fn();
    const midi = createControlBindings(t.params.registry, ['material.a.width'], [0], { warn });
    applyControlSlots(midi, [0.5]);
    expect(t.value('a.width')).toBe(5);
    t.write('a.glsl', shader({ other: { type: 'float', default: 1 } }));
    await t.settle();
    expect(t.gone).toEqual(['material.a.width']);
    applyControlSlots(midi, [0.6]);
    applyControlSlots(midi, [0.7]);
    expect(warn).toHaveBeenCalledTimes(1);
    t.write('a.glsl', shader(WIDTH));
    await t.settle();
    applyControlSlots(midi, [0.8]);
    expect(t.frame()!.user[0]).toBe(8);
  });

  it('`default` without a file has the built-in values; a file made later takes over', async () => {
    const t = setup({});
    t.place(mesh('1', {}));
    await t.settle();
    expect(t.ids()).toEqual(BUILTIN_MATERIAL_VALUES.map((x) => `default.${x}`));
    t.set('default.roughness', 0.3);
    t.set('default.metallic', 0.4);
    expect(t.frame()!.roughness).toBe(0.3);
    t.write('default.material.json', json('default', { values: { metallic: 0.8 } }));
    await t.settle();
    expect([t.value('default.roughness'), t.value('default.metallic')]).toEqual([0.3, 0.8]);
    // another missing material is no material: no params
    t.place(mesh('1', { material: 'nope' }));
    await t.settle();
    expect(t.ids().some((x) => x.startsWith('nope.'))).toBe(false);
  });

  it('restart goes back to the files; a deleted file keeps its last version and its params', async () => {
    const t = setup(FILES);
    t.place(mesh('1', { material: 'a' }));
    await t.settle();
    t.set('a.roughness', 0.6);
    t.remove('a.material.json');
    await t.settle();
    expect(t.frame()).toEqual({ ...A, roughness: 0.6 });
    restartMaterials(t.m);
    expect(t.frame()).toEqual(A);
  });

  it('a reload: the values of the previous page go to the materials of the first sync only', async () => {
    const t = setup(FILES);
    expect(resumeMaterialValue(t.m, 'material.a.width', 6)).toBe(true);
    expect(resumeMaterialValue(t.m, 'material.b.roughness', 0.1)).toBe(true);
    t.place(mesh('1', { material: 'a' }));
    await t.settle();
    expect(t.gone).toEqual(['material.b.roughness']);
    expect(t.frame()).toEqual({ ...A, user: [6, 0, 0, 0] });
    // the session may answer after the first sync
    expect(resumeMaterialValue(t.m, 'material.a.roughness', 0.7)).toBe(true);
    expect(resumeMaterialValue(t.m, 'material.b.roughness', 0.1)).toBe(false);
    expect(t.frame()!.roughness).toBe(0.7);
    t.place(mesh('1', { material: 'b' }));
    await t.settle();
    expect(t.frame()).toEqual(B);
  });

  it('C2: a file edited while no page was there is drawn with its new values; a live value comes back', async () => {
    const before = setup(FILES);
    before.place(mesh('1', { material: 'a' }));
    await before.settle();
    before.set('a.width', 6);
    const saved: Record<string, ParamValue> = {};
    liveFileValues(before.params, saved);
    const values = { roughness: 0.8, width: 3 };
    const t = setup({
      ...FILES,
      'a.material.json': json('a', { shader: 'a.glsl', values }),
    });
    for (const [id, v] of Object.entries(saved)) resumeMaterialValue(t.m, id, v);
    t.place(mesh('1', { material: 'a' }));
    await t.settle();
    expect(t.frame()).toEqual({ roughness: 0.8, user: [6, 0, 0, 0] });
  });

  it('M4R: a rename: the live values go on under the new id, a new file of the old name has none', async () => {
    const t = setup(FILES);
    t.place(mesh('1', { material: 'a' }));
    await t.settle();
    t.set('a.roughness', 0.6);
    t.set('a.width', 9);
    const text = FILES['a.material.json'];
    t.remove('a.material.json');
    t.write('c.material.json', text.replace('"id":"a"', '"id":"c"'));
    renameMaterialLive(t.m, 'a', 'c');
    expect(t.frame()).toEqual({ roughness: 0.6, user: [9, 0, 0, 0] }); // the scene still says a
    t.place(mesh('1', { material: 'c' }));
    await t.settle();
    expect(t.frame()).toEqual({ roughness: 0.6, user: [9, 0, 0, 0] });
    expect(t.ids().filter((x) => x.startsWith('a.'))).toEqual([]);
    t.write('a.material.json', text);
    t.place(mesh('1', { material: 'a' }));
    await t.settle();
    expect(t.frame()).toEqual(A);
    // back to a name that is loaded: what that one had live is not the renamed file's
    t.set('a.roughness', 0.1);
    renameMaterialLive(t.m, 'c', 'a');
    expect(t.frame()).toEqual({ roughness: 0.6, user: [9, 0, 0, 0] });
  });

  it('a restart before the shader is compiled drops the value that waited for it', async () => {
    const t = setup(FILES);
    resumeMaterialValue(t.m, 'material.a.width', 6);
    t.place(mesh('1', { material: 'a' }));
    t.frame();
    restartMaterials(t.m);
    await t.settle();
    expect(t.frame()).toEqual(A);
  });

  it('dispose takes the params out', async () => {
    const t = setup(FILES);
    t.place(mesh('1', { material: 'a' }));
    await t.settle();
    disposeMaterials(t.m);
    expect(t.ids()).toEqual([]);
    expect(t.params.files.sets.size).toBe(0);
  });
});
