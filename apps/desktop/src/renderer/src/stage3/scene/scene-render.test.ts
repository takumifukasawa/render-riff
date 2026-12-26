// SC02: the output renders the scene mirror: mesh instances (packing, revision-driven rebuild,
// buffer reuse), the systems the scene switches (particles / grid / capture source), the draw
// gate, and the mesh pass's uploads on a fake device.
import { MESH_SHAPE_IDS, MESH_SHAPES, srgbToLinear } from '@render-riff/gpu-pass';
import { legacyDefaultScene } from '@render-riff/scene/src/fixtures-v1';
import {
  applySceneOp,
  defaultScene,
  DEFAULT_ENTITY_IDS,
  emptyScene,
  sceneRegistry,
  type Entity,
  type Scene,
} from '@render-riff/scene';
import { describe, expect, it, vi } from 'vitest';
import type { FrameContext, FrameTargets, Pass } from '../pipeline/pass';
import { gatePass } from '../pipeline/gate-pass';
import {
  createMeshInstances,
  meshInstanceBounds,
  MESH_INSTANCE_FLOATS,
  MESH_MATERIAL_BYTES,
  MESH_MATERIAL_FLOATS,
  packMeshInstances,
  syncMeshInstances,
  type MeshSceneSource,
} from './mesh-instances';
import {
  createMeshPass,
  drawShadowMeshPass,
  encodeMeshPass,
  prepareMeshPass,
  statsMeshPass,
} from './mesh-pass';
import {
  BUILTIN_MATERIAL,
  type MeshMaterial,
  type MeshMaterialSource,
} from './mesh-material-source';
import { resolveMaterialValues, type MaterialDeclaration } from '@render-riff/scene';
import { createSceneSystems, syncSceneSystems, type SceneSystemsSource } from './scene-systems';
import {
  rolePathOf,
  roleSpec,
  rot,
  testEntity,
  withRole,
} from '@render-riff/scene/src/test-builders';

vi.stubGlobal('GPUBufferUsage', { VERTEX: 32, COPY_DST: 8, UNIFORM: 64, STORAGE: 128 });

const cube = (
  id: string,
  t: [number, number, number] = [0, 0, 0],
  color: [number, number, number] = [1, 0.5, 0],
  parent: string | null = null,
): Entity =>
  testEntity({
    id,
    name: id,
    parent,
    transform: { t, r: rot(), s: [1, 1, 1] },
    role: 'mesh',
    sub: 'cube',
    data: { color },
    components: [],
  });

const shaped = (
  id: string,
  kind: string,
  t: [number, number, number] = [0, 0, 0],
  s: [number, number, number] = [1, 1, 1],
): Entity => ({
  ...withRole(cube(id), roleSpec('mesh', kind, { color: [1, 1, 1] })),
  transform: { t, r: rot(), s },
});

type Mirror = SceneSystemsSource & MeshSceneSource;
const mirror = (scene: Scene, runtime: Scene = emptyScene(), revision = 1): Mirror => ({
  scene,
  runtime,
  revision,
  source: 'editor',
});
const scene = (...entities: Entity[]): Scene => ({ version: 8, entities });

describe('mesh instances (SC02)', () => {
  it('packs world matrix + linear colour per mesh entity, authored layer then runtime', () => {
    const m = createMeshInstances();
    const s = scene(
      cube('a', [1, 2, 3]),
      cube('b', [0, 1, 0], [0, 0, 1], 'a'),
      withRole({ ...cube('nomesh'), components: [] }, roleSpec('empty', undefined, {})),
    );
    const rt = scene(cube('r', [5, 0, 0], [0.5, 0.5, 0.5]));
    expect(syncMeshInstances(m, mirror(s, rt))).toBe(true);
    expect(m.count).toBe(3);
    const at = (i: number) => Array.from(m.data.subarray(i * 20, i * 20 + 20));
    // a: translation in column 3, colour sRGB -> linear
    expect(at(0).slice(12, 15)).toEqual([1, 2, 3]);
    expect(at(0)[16]).toBeCloseTo(1);
    expect(at(0)[17]).toBeCloseTo(srgbToLinear(0.5));
    expect(at(0)[18]).toBe(0);
    expect(at(0)[19]).toBe(1);
    // b: child of a -> world = parent * local
    expect(at(1).slice(12, 15)).toEqual([1, 3, 3]);
    expect(at(1).slice(16, 19)).toEqual([0, 0, 1]);
    // runtime entity after the authored ones
    expect(at(2).slice(12, 15)).toEqual([5, 0, 0]);
    expect(MESH_INSTANCE_FLOATS).toBe(20);
  });

  it('V604: a mesh switched off (enabled: false) is not drawn', () => {
    const m = createMeshInstances();
    const off = withRole(
      cube('off'),
      roleSpec('mesh', 'cube', { color: [1, 1, 1], enabled: false }),
    );
    syncMeshInstances(m, mirror(scene(cube('a'), off, cube('b', [0, 1, 0]))));
    expect(m.count).toBe(2);
  });

  it('M1a: sorted by shape, one range per shape in use; authored before runtime inside a shape', () => {
    // every kind the scene offers has a shape of its own
    expect(sceneRegistry.components.get('mesh')!.kinds.map((k) => k.id)).toEqual(MESH_SHAPE_IDS);
    const m = createMeshInstances();
    const src = mirror(
      scene(
        shaped('p', 'plane', [1, 0, 0]),
        shaped('s', 'sphere', [2, 0, 0]),
        cube('c', [3, 0, 0]),
      ),
      scene(cube('rc', [4, 0, 0]), shaped('rp', 'plane', [5, 0, 0])),
    );
    syncMeshInstances(m, src);
    expect(m.count).toBe(5);
    expect(m.ranges).toEqual([
      { shape: 'cube', first: 0, count: 2 },
      { shape: 'sphere', first: 2, count: 1 },
      { shape: 'plane', first: 3, count: 2 },
    ]);
    expect([0, 1, 2, 3, 4].map((i) => m.data[i * 20 + 12])).toEqual([3, 4, 2, 1, 5]);
    // cubes only: one range, scene order
    syncMeshInstances(m, mirror(scene(cube('a'), cube('b')), emptyScene(), 2));
    expect(m.ranges).toEqual([{ shape: 'cube', first: 0, count: 2 }]);
    syncMeshInstances(m, null);
    expect(m.ranges).toEqual([]);
  });

  it('M1a: the shadow bounds take a plane as flat', () => {
    const m = createMeshInstances();
    syncMeshInstances(m, mirror(scene(shaped('p', 'plane', [0, 1, 0], [8, 8, 8]))));
    expect(meshInstanceBounds(m)).toEqual({ min: [-4, 1, -4], max: [4, 1, 4] });
    const s = shaped('s', 'sphere', [0, 2, 0], [2, 2, 2]);
    syncMeshInstances(m, mirror(scene(s, cube('c', [5, 0, 0])), emptyScene(), 2));
    expect(meshInstanceBounds(m)).toEqual({ min: [-1, -0.5, -1], max: [5.5, 3, 1] });
  });

  it('rebuilds only when the revision changes; reuses the array while it fits', () => {
    const m = createMeshInstances(4);
    const src = mirror(scene(cube('a')));
    syncMeshInstances(m, src);
    const data = m.data;
    expect(m.rebuilds).toBe(1);
    for (let i = 0; i < 10; i++) expect(syncMeshInstances(m, src)).toBe(false);
    expect(m.rebuilds).toBe(1);
    expect(m.version).toBe(1);
    // a change: rebuilt into the same array
    const moved = applySceneOp(src.scene, {
      op: 'set',
      id: 'a',
      path: ['transform', 't', 0],
      value: 2,
    }).scene;
    expect(syncMeshInstances(m, mirror(moved, emptyScene(), 2))).toBe(true);
    expect(m.rebuilds).toBe(2);
    expect(m.data).toBe(data);
    expect(m.data[12]).toBe(2);
    // more instances than fit: grows (doubling) and keeps every instance
    const many = scene(...Array.from({ length: 9 }, (_, i) => cube(`c${i}`, [i, 0, 0])));
    syncMeshInstances(m, mirror(many, emptyScene(), 3));
    expect(m.count).toBe(9);
    expect(m.data.length).toBe(16 * MESH_INSTANCE_FLOATS);
    expect(m.data[8 * 20 + 12]).toBe(8);
    // no source (no mirror): nothing drawn, once
    expect(syncMeshInstances(m, null)).toBe(true);
    expect(m.count).toBe(0);
    expect(syncMeshInstances(m, null)).toBe(false);
  });
});

describe('material records (M1b)', () => {
  const values = (id: string, data: Record<string, unknown>, kind = 'cube'): Entity =>
    withRole(cube(id), roleSpec('mesh', kind, data));
  const record = (m: ReturnType<typeof createMeshInstances>, i: number) =>
    Array.from(m.materials.subarray(i * MESH_MATERIAL_FLOATS, (i + 1) * MESH_MATERIAL_FLOATS));

  it('112 B per instance: colour, emissive, roughness / metallic, 16 user floats; the vertex colour is the same', () => {
    expect(MESH_MATERIAL_BYTES).toBe(112);
    const m = createMeshInstances(1);
    syncMeshInstances(
      m,
      mirror(
        scene(
          values('s', { params: { roughness: 0.25, metallic: 1, emissive: [4, 0, 2] } }, 'sphere'),
          values('c', { color: [1, 0, 0] }),
        ),
      ),
    );
    const grey = Math.fround(srgbToLinear(0.8));
    const user = new Array<number>(16).fill(0);
    // sorted by shape: the records follow the instances
    expect(record(m, 0)).toEqual([1, 0, 0, 1, 0, 0, 0, 0, 0.5, 0, 1, 1, ...user]);
    expect(record(m, 1)).toEqual([grey, grey, grey, 1, 4, 0, 2, 0, 0.25, 1, 1, 1, ...user]);
    for (const i of [0, 1])
      expect(Array.from(m.data.subarray(i * 20 + 16, i * 20 + 20))).toEqual(
        record(m, i).slice(0, 4),
      );
    // the slot's next owner starts from its own values
    syncMeshInstances(m, mirror(scene(cube('x'), values('y', {})), emptyScene(), 2));
    expect(record(m, 1)).toEqual([grey, grey, grey, 1, 0, 0, 0, 0, 0.5, 0, 1, 1, ...user]);
  });

  it('M3d: emissiveIntensity multiplies the emissive; without it the bytes are the same', () => {
    const packed = (params: Record<string, unknown>) => {
      const m = createMeshInstances(1);
      syncMeshInstances(m, mirror(scene(values('a', { params }))));
      return record(m, 0);
    };
    const emissive = [0.1, 0.7, 3.3];
    const plain = packed({ emissive });
    expect(plain.slice(4, 8)).toEqual([...emissive.map(Math.fround), 0]);
    expect(packed({ emissive, emissiveIntensity: 1 })).toEqual(plain);
    const at = (emissiveIntensity: number) => packed({ emissive: [1, 0.5, 0], emissiveIntensity });
    expect(at(4).slice(4, 8)).toEqual([4, 2, 0, 0]);
    expect(at(0).slice(4, 8)).toEqual([0, 0, 0, 0]);
    // nothing else of the record moves
    const rest = (r: number[]) => [...r.slice(0, 4), ...r.slice(8)];
    expect(rest(at(4))).toEqual(rest(plain));
  });

  it('a value that does not fit is skipped with one warning; again only after it fitted', () => {
    const warn = vi.fn();
    const m = createMeshInstances(4, { warn });
    let rev = 0;
    const show = (params: Record<string, unknown>) =>
      syncMeshInstances(m, mirror(scene(values('a', { params })), emptyScene(), ++rev));
    show({ roughness: 3, metallic: 1 });
    show({ roughness: 4, metallic: 1 });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toMatch(/entity a: .*roughness = 3 .*\[0, 1\]/);
    expect(record(m, 0).slice(8, 10)).toEqual([0.5, 1]);
    show({ roughness: 4, glow: 1 });
    expect(warn).toHaveBeenCalledTimes(2);
    show({ roughness: 1 });
    show({ roughness: 4 });
    expect(warn).toHaveBeenCalledTimes(3);
  });

  it('cost of repacking 1000 meshes with changing values (logged, no limit)', () => {
    const many = Array.from({ length: 1000 }, (_, i) =>
      values(`m${i}`, { color: [1, 0.5, 0], params: { roughness: 0, emissive: [0, 0, 0] } }),
    );
    const m = createMeshInstances(1024);
    const src = mirror(scene(...many));
    const ms: number[] = [];
    for (let f = 0; f < 200; f++) {
      for (const e of many) {
        const p = e.components[0]!.data['params'] as Record<string, unknown>;
        p['roughness'] = (f % 100) / 100;
      }
      const t = performance.now();
      packMeshInstances(m, src);
      ms.push(performance.now() - t);
    }
    expect(m.count).toBe(1000);
    expect(record(m, 999)[8]).toBeCloseTo(0.99);
    ms.sort((a, b) => a - b);
    console.log(
      `[m1b] repack 1000 meshes: median ${ms[100]!.toFixed(3)} ms, p95 ${ms[190]!.toFixed(3)} ms`,
    );
  });
});

describe('scene systems (SC02)', () => {
  it('everything on before any scene; the default scene keeps everything on', () => {
    const s = createSceneSystems();
    syncSceneSystems(s, { ...mirror(emptyScene()), source: 'none' });
    expect(s).toMatchObject({ capture: true });
    expect(s.grids).toHaveLength(1);
    expect(syncSceneSystems(s, mirror(defaultScene(), emptyScene(), 5))).toBe(true);
    // S401: no iPhone Source in the default scene: the capture system is off until it is added
    expect(s).toMatchObject({ capture: false, revision: 5 });
    expect(syncSceneSystems(s, mirror(legacyDefaultScene(), emptyScene(), 6))).toBe(true);
    expect(s).toMatchObject({ capture: true, revision: 6 });
    syncSceneSystems(s, mirror(defaultScene(), emptyScene(), 5));
    expect(Array.from(s.grids[0]!)).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    expect(syncSceneSystems(s, mirror(defaultScene(), emptyScene(), 5))).toBe(false);
  });

  it('presence + enabled switch each system; the grid entity places the grid', () => {
    const s = createSceneSystems();
    let sc = legacyDefaultScene();
    const set = (id: string, path: (string | number)[], value?: unknown) =>
      (sc = applySceneOp(sc, { op: 'set', id, path, value }).scene);
    set(DEFAULT_ENTITY_IDS.grid, rolePathOf('grid', 'enabled'), false);
    syncSceneSystems(s, mirror(sc, emptyScene(), 1));
    expect(s).toMatchObject({ capture: true, grids: [] });
    sc = applySceneOp(sc, { op: 'remove', id: DEFAULT_ENTITY_IDS.captureSource }).scene;
    set(DEFAULT_ENTITY_IDS.grid, rolePathOf('grid', 'enabled'), true);
    set(DEFAULT_ENTITY_IDS.grid, ['transform', 't'], [0, 1, 0]);
    syncSceneSystems(s, mirror(sc, emptyScene(), 2));
    expect(s.capture).toBe(false);
    expect(s.grids).toHaveLength(1);
    expect(s.grids[0]![13]).toBe(1);
    // an empty scene: nothing; a runtime entity counts too
    syncSceneSystems(
      s,
      mirror(
        scene(withRole(cube('x'), roleSpec('particles', undefined, { lane: 'pointcloud' }))),
        scene(withRole(cube('r'), roleSpec('grid', undefined, { enabled: true }))),
        3,
      ),
    );
    expect(s).toMatchObject({ capture: false });
    expect(s.grids).toHaveLength(1);
    // A401: the capture system follows the registry (`systems: ['capture']`, iPhone extension);
    // a disabled one or a Missing type never counts
    const src = (enabled: boolean, type = 'iphoneSource') =>
      mirror(
        scene(withRole(cube('i'), roleSpec(type, undefined, { enabled }))),
        emptyScene(),
        10 + Number(enabled),
      );
    syncSceneSystems(s, src(true));
    expect(s.capture).toBe(true);
    syncSceneSystems(s, src(false));
    expect(s.capture).toBe(false);
    syncSceneSystems(s, { ...src(true, 'futureSource'), revision: 20 });
    expect(s.capture).toBe(false);
  });
});

describe('gatePass (SC02)', () => {
  it('skips only the draw hooks while off', () => {
    const calls: string[] = [];
    const p: Pass = {
      name: 'p',
      slot: 'transparent',
      prepare: () => void calls.push('prepare'),
      encode: () => void calls.push('encode'),
      drawTransparent: () => void calls.push('draw'),
    };
    let on = false;
    const g = gatePass(p, () => on);
    const args = [{} as GPUCommandEncoder, {} as FrameTargets, {} as FrameContext] as const;
    g.prepare!(args[2]);
    g.encode!(...args);
    g.drawTransparent!(...args);
    on = true;
    g.encode!(...args);
    g.drawTransparent!(...args);
    expect(calls).toEqual(['prepare', 'encode', 'draw']);
    expect(g.name).toBe('p');
    expect(g.drawOpaque).toBeUndefined();
  });
});

describe('mesh pass on a fake device (SC02)', () => {
  const fake = () => {
    const writes: string[] = [];
    const created: string[] = [];
    const device = {
      createBuffer: (d: GPUBufferDescriptor) => {
        created.push(`${d.label} ${d.size}`);
        return { label: d.label, size: d.size, destroy: () => {} };
      },
      createShaderModule: () => ({}),
      createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
      createBindGroup: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      queue: { writeBuffer: (b: GPUBuffer) => void writes.push(b.label) },
    } as unknown as GPUDevice;
    const draws: number[] = [];
    const drawArgs: number[][] = [];
    const pipelines: unknown[] = [];
    const encoder = {
      beginRenderPass: () => ({
        setPipeline: (p: GPURenderPipeline) => void pipelines.push(p),
        setBindGroup: () => {},
        setVertexBuffer: () => {},
        draw: (...a: number[]) => {
          draws.push(a[1]!);
          drawArgs.push(a);
        },
        end: () => {},
      }),
    } as unknown as GPUCommandEncoder;
    const ctx = {
      device,
      cameraBuffer: { label: 'cam' },
      cam: { outputWidth: 256, outputHeight: 144 },
      time: 0,
      dt: 0,
      colorFormat: 'rgba16float',
      depthFormat: 'depth32float',
    } as unknown as FrameContext;
    return { writes, created, draws, drawArgs, pipelines, encoder, ctx };
  };

  it('uploads the instances only when the scene revision changes; one instanced draw', () => {
    const f = fake();
    let src: Mirror | null = mirror(scene(cube('a'), cube('b', [2, 0, 0])), emptyScene(), 1);
    const pass = createMeshPass({ scene: () => src });
    const targets = {
      color: {},
      depth: {},
      gbuffer: { albedo: {}, normal: {}, velocity: {} },
    } as unknown as FrameTargets;
    for (let i = 0; i < 5; i++) {
      prepareMeshPass(pass, f.ctx);
      encodeMeshPass(pass, f.encoder, targets, f.ctx);
    }
    const instWrites = () => f.writes.filter((w) => w === 'scene meshes: instances').length;
    expect(instWrites()).toBe(1);
    expect(f.writes.filter((w) => w === 'scene meshes: materials')).toHaveLength(1);
    expect(f.draws).toEqual([2, 2, 2, 2, 2]);
    expect(statsMeshPass(pass)).toEqual({
      count: 2,
      rebuilds: 1,
      uploads: 1,
      capacity: 16,
      draws: 1,
      pipelines: 1,
      textureGroups: 0,
    });
    // without a G-buffer the pass refuses to draw (a deferred writer never drops it silently)
    expect(() =>
      encodeMeshPass(pass, f.encoder, { color: {}, depth: {} } as unknown as FrameTargets, f.ctx),
    ).toThrow(/G-buffer/);
    // a change: one more upload into the same buffer
    src = mirror(scene(cube('a')), emptyScene(), 2);
    prepareMeshPass(pass, f.ctx);
    prepareMeshPass(pass, f.ctx);
    expect(instWrites()).toBe(2);
    expect(f.created.filter((c) => c.startsWith('scene meshes: instances'))).toHaveLength(1);
    // 20 instances: the buffer grows once (16 -> 32)
    src = mirror(scene(...Array.from({ length: 20 }, (_, i) => cube(`c${i}`))), emptyScene(), 3);
    prepareMeshPass(pass, f.ctx);
    expect(statsMeshPass(pass).capacity).toBe(32);
    // nothing to draw: no render pass at all
    src = mirror(emptyScene(), emptyScene(), 4);
    prepareMeshPass(pass, f.ctx);
    const before = f.draws.length;
    encodeMeshPass(pass, f.encoder, targets, f.ctx);
    expect(f.draws.length).toBe(before);
  });

  it('M1a: one draw per shape with its vertex range and firstInstance, the shadow map likewise', () => {
    const f = fake();
    const pass = createMeshPass({
      scene: () => mirror(scene(shaped('p', 'plane'), cube('c'), shaped('s', 'sphere'), cube('d'))),
    });
    prepareMeshPass(pass, f.ctx);
    const targets = {
      color: {},
      depth: {},
      gbuffer: { albedo: {}, normal: {}, velocity: {} },
    } as unknown as FrameTargets;
    encodeMeshPass(pass, f.encoder, targets, f.ctx);
    const { cube: c, sphere: s, plane: p } = MESH_SHAPES;
    const want = [
      [c.count, 2, c.first, 0],
      [s.count, 1, s.first, 2],
      [p.count, 1, p.first, 3],
    ];
    expect(f.drawArgs.splice(0)).toEqual(want);
    drawShadowMeshPass(pass, f.encoder, { depth: {}, depthFormat: 'depth32float' } as never, f.ctx);
    expect(f.drawArgs).toEqual(want);
    expect(pass.shadowDraws).toBe(1);
  });

  it('M2b: one draw per shape and shader; the shadow map one per shape; bypass = built-in only', () => {
    const f = fake();
    const pipe = { 'a.glsl': { name: 'a' }, 'b.glsl': { name: 'b' } } as Record<string, unknown>;
    let bypass = false;
    const materials = fakeMaterials({
      a: { shader: 'a.glsl', values: null, declaration: null },
      a2: { shader: 'a.glsl', values: null, declaration: null },
      b: { shader: 'b.glsl', values: null, declaration: null },
      waiting: { shader: 'c.glsl', values: null, declaration: null },
    });
    materials.pipeline = (shader) => (pipe[shader] as GPURenderPipeline) ?? null;
    const src = mirror(
      scene(
        withMaterial(cube('1'), 'b'),
        withMaterial(cube('2'), 'a'),
        cube('3'),
        withMaterial(shaped('4', 'sphere'), 'a2'),
        withMaterial(cube('5'), 'a2'),
        withMaterial(cube('6'), 'waiting'),
      ),
    );
    const pass = createMeshPass({
      scene: () => src,
      materials,
      bypassUser: () => bypass,
    });
    const targets = {
      color: {},
      depth: {},
      gbuffer: { albedo: {}, normal: {}, velocity: {} },
    } as unknown as FrameTargets;
    prepareMeshPass(pass, f.ctx);
    encodeMeshPass(pass, f.encoder, targets, f.ctx);
    const { cube: c, sphere: s } = MESH_SHAPES;
    expect(f.drawArgs.splice(0)).toEqual([
      [c.count, 1, c.first, 0],
      [c.count, 2, c.first, 1],
      [c.count, 1, c.first, 3],
      [c.count, 1, c.first, 4],
      [s.count, 1, s.first, 5],
    ]);
    expect(f.pipelines.splice(0)).toEqual([
      pass.pipeline, // no shader: the built-in material
      pipe['a.glsl'],
      pipe['b.glsl'],
      pass.pipeline, // never compiled: the built-in look
      pipe['a.glsl'],
    ]);
    drawShadowMeshPass(pass, f.encoder, { depth: {}, depthFormat: 'depth32float' } as never, f.ctx);
    expect(f.drawArgs.splice(0)).toEqual([
      [c.count, 5, c.first, 0],
      [s.count, 1, s.first, 5],
    ]);
    bypass = true;
    f.pipelines.length = 0;
    encodeMeshPass(pass, f.encoder, targets, f.ctx);
    expect(f.pipelines).toEqual([pass.pipeline]);
    expect(pass.uploads).toBe(1);
  });
});

const withMaterial = (e: Entity, material: string, params?: Record<string, unknown>): Entity =>
  withRole(
    e,
    roleSpec('mesh', e.id === '4' ? 'sphere' : 'cube', { material, ...(params ? { params } : {}) }),
  );

function fakeMaterials(byId: Record<string, MeshMaterial>) {
  const self = {
    rev: 1,
    byId,
    revision: () => self.rev,
    of: (id: string) => self.byId[id] ?? BUILTIN_MATERIAL,
    waiting: () => false,
    imaged: () => false,
    pipeline: (() => null) as MeshMaterialSource['pipeline'],
  };
  return self;
}

describe('mesh instances with materials (M2b)', () => {
  const declaration: MaterialDeclaration = {
    doc: null,
    params: [param('width', 'float', [0.5], 0), param('tint', 'vec3', [1, 1, 1], 1)],
  };
  const user = (m: ReturnType<typeof createMeshInstances>, i: number) =>
    Array.from(m.materials.subarray(i * MESH_MATERIAL_FLOATS + 12, i * MESH_MATERIAL_FLOATS + 17));

  it('declared default < the material < the entity, in the record', () => {
    const m = createMeshInstances();
    const mats = fakeMaterials({
      s: {
        shader: 's.glsl',
        declaration,
        values: resolveMaterialValues({ roughness: 0.25, tint: [0, 1, 0] }, declaration),
      },
    });
    const src = mirror(
      scene(withMaterial(cube('a'), 's'), withMaterial(cube('b'), 's', { width: 2, metallic: 1 })),
    );
    expect(syncMeshInstances(m, src, mats)).toBe(true);
    expect(user(m, 0)).toEqual([0.5, 0, 1, 0, 0]);
    expect(user(m, 1)).toEqual([2, 0, 1, 0, 0]);
    expect(Array.from(m.materials.subarray(8, 10))).toEqual([0.25, 0]);
    expect(
      Array.from(m.materials.subarray(MESH_MATERIAL_FLOATS + 8, MESH_MATERIAL_FLOATS + 10)),
    ).toEqual([0.25, 1]);
  });

  it('packs again on a scene or a material revision only, and a value does not stay behind', () => {
    const m = createMeshInstances();
    const values = (width: number) => ({
      s: { shader: 's.glsl', declaration, values: resolveMaterialValues({ width }, declaration) },
    });
    const mats = fakeMaterials(values(1));
    const src = mirror(scene(withMaterial(cube('a'), 's')));
    syncMeshInstances(m, src, mats);
    const { data, materials, draws } = m;
    for (let i = 0; i < 5; i++) expect(syncMeshInstances(m, src, mats)).toBe(false);
    expect([m.data, m.materials, m.draws]).toEqual([data, materials, draws]);
    expect(m.draws).toBe(draws);
    mats.byId = values(3);
    mats.rev++;
    expect(syncMeshInstances(m, src, mats)).toBe(true);
    expect(user(m, 0)[0]).toBe(3);
    mats.byId = {}; // the material is gone: no user floats
    mats.rev++;
    syncMeshInstances(m, src, mats);
    expect(user(m, 0)).toEqual([0, 0, 0, 0, 0]);
    expect(m.draws).toEqual([{ shape: 'cube', first: 0, count: 1, shader: null, textures: null }]);
  });

  it('an unknown param is reported only once the shader is known', () => {
    const warn = vi.fn();
    const m = createMeshInstances(16, { warn });
    const mats = fakeMaterials({ s: { shader: 's.glsl', values: null, declaration: null } });
    const src = mirror(scene(withMaterial(cube('a'), 's', { nope: 1 })));
    syncMeshInstances(m, src, mats);
    expect(warn).not.toHaveBeenCalled();
    mats.byId = { s: { shader: 's.glsl', values: null, declaration } };
    mats.rev++;
    syncMeshInstances(m, src, mats);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toMatch(/entity a: the value nope = 1 is ignored/);
  });
});

function param(
  name: string,
  type: 'float' | 'vec3',
  value: number[],
  offset: number,
): MaterialDeclaration['params'][number] {
  return {
    name,
    type,
    default: value,
    min: null,
    max: null,
    unit: null,
    doc: '',
    offset,
    size: value.length,
  };
}
