// M4T: meshes with images on a fake device: the record's texture fields, one draw per set of images,
// and nothing made or bound for a scene without any.
import { srgbToLinear } from '@render-riff/gpu-pass';
import { emptyScene, resolveMaterialValues, type Entity } from '@render-riff/scene';
import { rot, testEntity } from '@render-riff/scene/src/test-builders';
import { describe, expect, it, vi } from 'vitest';
import type { FrameContext, FrameTargets } from '../pipeline/pass';
import { textureSetOf, type TextureImage } from './material-textures';
import { createMeshInstances, MESH_MATERIAL_FLOATS, syncMeshInstances } from './mesh-instances';
import type { MeshMaterial, MeshMaterialSource } from './mesh-material-source';
import {
  buildMaterialPipeline,
  createMeshPass,
  encodeMeshPass,
  MESH_VERTEX_WGSL,
  prepareMeshPass,
  statsMeshPass,
} from './mesh-pass';

vi.stubGlobal('GPUBufferUsage', { VERTEX: 32, COPY_DST: 8, UNIFORM: 64, STORAGE: 128 });

const cube = (id: string, material?: string): Entity =>
  testEntity({
    ...{ id, name: id, transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] } },
    ...{ role: 'mesh', sub: 'cube', data: material === undefined ? {} : { material } },
  });
const mirror = (...entities: Entity[]) => ({
  ...{ scene: { version: 8 as const, entities }, runtime: emptyScene() },
  ...{ revision: 1, source: 'editor' as const },
});

type Desc = { label?: string; entries?: { binding: number; resource: unknown }[] };

function fakeGpu() {
  const made: string[] = [];
  const groups: Desc[] = [];
  const bound: [number, unknown][] = [];
  const pipelines: string[] = [];
  const make = (kind: string) => (d: Desc) => {
    made.push(`${kind}: ${d.label}`);
    return { ...d, destroy: () => {}, createView: () => `view of ${d.label}` };
  };
  const device = {
    createBuffer: make('buffer'),
    createTexture: make('texture'),
    createSampler: make('sampler'),
    createShaderModule: make('module'),
    createRenderPipeline: make('pipeline'),
    createRenderPipelineAsync: async (d: Desc) => make('pipeline')(d),
    createBindGroup: (d: Desc) => (groups.push(d), d),
    createBindGroupLayout: make('group layout'),
    createPipelineLayout: make('layout'),
    queue: { writeBuffer: () => {}, writeTexture: () => {} },
  } as unknown as GPUDevice;
  const encoder = {
    beginRenderPass: () => ({
      setPipeline: (p: Desc) => void pipelines.push(p.label!),
      setBindGroup: (i: number, g: unknown) => void (i === 3 && bound.push([i, g])),
      setVertexBuffer: () => {},
      draw: () => {},
      end: () => {},
    }),
  } as unknown as GPUCommandEncoder;
  const ctx = {
    device,
    cameraBuffer: { label: 'cam' },
    cam: { outputWidth: 256, outputHeight: 144 },
    ...{ time: 0, dt: 0, colorFormat: 'rgba16float', depthFormat: 'depth32float' },
  } as unknown as FrameContext;
  return { device, encoder, ctx, made, groups, bound, pipelines };
}
const targets = {
  ...{ color: {}, depth: {} },
  gbuffer: { albedo: {}, normal: {}, velocity: {} },
} as unknown as FrameTargets;

const image = (id: number, device: GPUDevice): TextureImage =>
  ({ id, device, view: `image ${id}`, bytes: 4 }) as unknown as TextureImage;
const slots = (o: Record<number, TextureImage>) =>
  textureSetOf(Array.from({ length: 8 }, (_, i) => o[i] ?? null));

function materials(byId: Record<string, Partial<MeshMaterial>>): MeshMaterialSource {
  const full = (m: Partial<MeshMaterial>): MeshMaterial => ({
    ...{ shader: null, values: null, declaration: undefined },
    ...m,
  });
  return {
    revision: () => 1,
    of: (id) => full(byId[id] ?? {}),
    waiting: () => false,
    imaged: () => false,
    pipeline: () => null,
  };
}

describe('records and draws', () => {
  it('the mask and uvScale are in the record; a uvScale of 0 is not "not set"', () => {
    const { device } = fakeGpu();
    const m = createMeshInstances();
    const set = slots({ 0: image(1, device), 3: image(2, device) });
    const values = resolveMaterialValues({ uvScale: [3, 0] }, undefined);
    syncMeshInstances(
      m,
      mirror(cube('a', 't'), cube('b')),
      materials({ t: { values, textures: set } }),
    );
    const at = (i: number) => {
      const r = Array.from(m.materials.subarray(i * MESH_MATERIAL_FLOATS));
      return [r[7], r[10], r[11]];
    };
    // sorted: no images first
    expect(at(0)).toEqual([0, 1, 1]);
    expect(at(1)).toEqual([9, 3, Math.fround(1e-6)]);
    expect(m.materials[MESH_MATERIAL_FLOATS]).toBe(Math.fround(srgbToLinear(0.8)));
  });

  it('meshes with the same images share a draw', () => {
    const { device } = fakeGpu();
    const m = createMeshInstances();
    const x = image(1, device);
    const mats = materials({
      ...{ a: { textures: slots({ 0: x }) }, b: { textures: slots({ 0: x }) } },
      c: { textures: slots({ 2: x }) },
    });
    const src = mirror(cube('1', 'a'), cube('2', 'c'), cube('3', 'b'), cube('4'));
    syncMeshInstances(m, src, mats);
    expect(m.draws.map((d) => [d.first, d.count, d.textures?.key ?? null])).toEqual([
      [0, 1, null],
      [1, 1, ',,1,,,,,'],
      [2, 2, '1,,,,,,,'],
    ]);
  });
});

describe('the pass', () => {
  const drawn = async (mats: (d: GPUDevice) => Record<string, Partial<MeshMaterial>>) => {
    const f = fakeGpu();
    const src = mirror(cube('0'), cube('1', 'a'), cube('2', 'b'));
    const pass = createMeshPass({ scene: () => src, materials: materials(mats(f.device)) });
    const frame = async () => {
      f.bound.length = f.pipelines.length = 0;
      prepareMeshPass(pass, f.ctx);
      encodeMeshPass(pass, f.encoder, targets, f.ctx);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    };
    await frame();
    const first = [...f.pipelines];
    await frame();
    return { ...f, first, stats: statsMeshPass(pass), frame };
  };

  it('no images: no texture, sampler, layout, pipeline or bind group more than before', async () => {
    const t = await drawn(() => ({}));
    expect(t.made.filter((x) => /texture|sampler/i.test(x))).toEqual([]);
    expect(t.made.filter((x) => x.startsWith('pipeline'))).toHaveLength(1);
    expect(t.bound).toEqual([]);
    expect(t.stats).toMatchObject({ draws: 1, pipelines: 1, textureGroups: 0 });
    expect(MESH_VERTEX_WGSL).not.toContain('uv: vec2f');
  });

  it('images: the textured built-in pipeline once it is ready, one bind group per set, kept', async () => {
    const t = await drawn((d) => ({
      a: { textures: slots({ 0: image(1, d) }) },
      b: { textures: slots({ 0: image(2, { id: 'lost' } as never) }) },
    }));
    expect(t.first).toHaveLength(1); // plain until then
    expect(t.pipelines).toHaveLength(2);
    expect(t.stats).toMatchObject({ draws: 3, pipelines: 2, textureGroups: 2 });
    const { length } = t.groups;
    await t.frame();
    expect(t.groups).toHaveLength(length);
    const resources = t.bound.map(([, g]) => (g as Desc).entries!.map((e) => e.resource));
    expect(resources[0]![1]).toBe('image 1');
    expect(resources[0]![2]).toMatch(/none/);
    expect(resources[1]![1]).toMatch(/none/); // an image of a lost device
  });

  it('only a normal image: the textured pipeline too (M4N)', async () => {
    const t = await drawn((d) => ({ a: { textures: slots({ 1: image(1, d) }) } }));
    expect(t.pipelines).toHaveLength(2);
    const [, group] = t.bound[0]!;
    const resources = (group as Desc).entries!.map((e) => e.resource);
    expect(resources[1]).toMatch(/none/);
    expect(resources[2]).toBe('image 1');
  });

  it('a file: the layout follows the bindings of its WGSL', async () => {
    const { device, made } = fakeGpu();
    await buildMaterialPipeline(device, {} as GPUShaderModule, '@group(2) @binding(0)');
    expect(made).not.toContain('layout: scene meshes, textured');
    await buildMaterialPipeline(device, {} as GPUShaderModule, '@group(3) @binding(0)');
    expect(made).toContain('layout: scene meshes, textured');
    expect(made.at(-1)).toBe('pipeline: material, textured');
  });
});
