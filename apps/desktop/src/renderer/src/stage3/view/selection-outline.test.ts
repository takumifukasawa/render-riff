// SV02e (decision 0018 addendum "SV02 look and rollout", SV02-Q3): the selection outline's mask
// takes the selected meshes and SDF objects only; shape-less actors (lights, particles, cameras,
// grids) give nothing (their icon / helper highlight marks them); nothing selected = no draws.
import { describe, expect, it, vi } from 'vitest';
import { createHelperPass, type HelperOutlineSource } from './helper-pass';
import type { Entity, Scene } from '@render-riff/scene';
import { createSdfObjects, syncSdfObjects } from '../scene/sdf-objects';
import {
  OUTLINE_EDGE_WGSL,
  OUTLINE_MASK_WGSL,
  outlineRadiusPx,
  sdfEntityIds,
  selectionOutlineShapes,
} from './selection-outline';
import {
  roleSpec,
  type RoleSpec,
  rot,
  testEntity,
  withRole,
} from '@render-riff/scene/src/test-builders';

const base = (id: string, role: RoleSpec, extra: Partial<Entity> = {}): Entity =>
  withRole(
    testEntity({
      id,
      name: id,
      parent: null,
      transform: { t: [1, 2, 3], r: rot(), s: [2, 2, 2] },
      components: [],
      ...extra,
    }),
    role,
  );
const cube = (id: string, extra: Partial<Entity> = {}) =>
  base(id, roleSpec('mesh', 'cube', { color: [1, 0, 1] }) as RoleSpec, extra);
const sdf = (id: string, enabled?: boolean) =>
  base(
    id,
    roleSpec('sdf', undefined, {
      map: 'sphere.glsl',
      size: [0.5, 0.5, 0.5],
      color: [1, 1, 1],
      ...(enabled === undefined ? {} : { enabled }),
    }) as RoleSpec,
  );
const light = (id: string) =>
  base(
    id,
    roleSpec('light', 'point', {
      color: [1, 1, 1],
      intensity: 5,
      range: 10,
    }) as unknown as RoleSpec,
  );
const scene = (entities: Entity[]): Scene => ({ version: 8, entities });

const SRC = {
  scene: scene([cube('a'), cube('b'), sdf('s1'), sdf('off', false), sdf('s2'), light('l')]),
  runtime: scene([cube('r'), sdf('rs')]),
  revision: 1,
};

describe('selection outline shapes (SV02e)', () => {
  it('the mask covers the selected mesh only (its world matrix)', () => {
    const s = selectionOutlineShapes(SRC, ['b'], []);
    expect(s.meshes).toBe(1);
    // translation of b's world matrix (column-major, last column)
    expect([...s.models.slice(12, 15)]).toEqual([1, 2, 3]);
    expect(s.sdf.size).toBe(0);
  });

  it('a runtime-layer mesh and several selected are all taken, others are not', () => {
    const s = selectionOutlineShapes(SRC, ['r', 'a'], []);
    expect(s.meshes).toBe(2);
  });

  it('M1a: the matrices are sorted by shape (the mask draws each selected shape as itself)', () => {
    const mesh = (id: string, kind: string, x: number) =>
      base(id, roleSpec('mesh', kind, { color: [1, 0, 1] }) as RoleSpec, {
        transform: { t: [x, 0, 0], r: rot(), s: [1, 1, 1] },
      });
    const src = {
      scene: scene([mesh('p', 'plane', 1), mesh('s', 'sphere', 2), mesh('c', 'cube', 3)]),
      runtime: scene([mesh('s2', 'sphere', 4)]),
      revision: 1,
    };
    const s = selectionOutlineShapes(src, ['p', 's', 'c', 's2'], []);
    expect(s.meshes).toBe(4);
    expect(s.ranges).toEqual([
      { shape: 'cube', first: 0, count: 1 },
      { shape: 'sphere', first: 1, count: 2 },
      { shape: 'plane', first: 3, count: 1 },
    ]);
    expect([0, 1, 2, 3].map((i) => s.models[i * 16 + 12])).toEqual([3, 2, 4, 1]);
    expect(selectionOutlineShapes(src, ['p'], []).ranges).toEqual([
      { shape: 'plane', first: 0, count: 1 },
    ]);
  });

  it('selected SDF objects are picked by their record (the SDF pass list order)', () => {
    const o = createSdfObjects();
    syncSdfObjects(o, SRC);
    // the view's id list follows the SDF objects list exactly (enabled, both layers)
    expect(sdfEntityIds(SRC)).toEqual(['s1', 's2', 'rs']);
    expect(sdfEntityIds(SRC).length).toBe(o.list.length);
    const s = selectionOutlineShapes(SRC, ['s2', 'rs'], o.list);
    expect(s.meshes).toBe(0);
    expect(s.sdf.has(o.list[1]!)).toBe(true);
    expect(s.sdf.has(o.list[2]!)).toBe(true);
    expect(s.sdf.has(o.list[0]!)).toBe(false);
  });

  it('shape-less actors (a light) and a disabled SDF object give no mask', () => {
    const o = createSdfObjects();
    syncSdfObjects(o, SRC);
    const s = selectionOutlineShapes(SRC, ['l', 'off'], o.list);
    expect(s.meshes).toBe(0);
    expect(s.sdf.size).toBe(0);
  });

  it('nothing selected / no scene = nothing to draw', () => {
    expect(selectionOutlineShapes(SRC, [], []).meshes).toBe(0);
    expect(selectionOutlineShapes(null, ['a'], []).meshes).toBe(0);
  });

  it('outline width follows the picture scale (2 CSS px, clamped)', () => {
    expect(outlineRadiusPx(1)).toBe(2);
    expect(outlineRadiusPx(2)).toBe(4);
    expect(outlineRadiusPx(0.2)).toBe(1);
    expect(outlineRadiusPx(10)).toBe(6);
  });

  it('the edge shader draws faint where the selected shape is behind the scene', () => {
    expect(OUTLINE_EDGE_WGSL).toContain('sceneDepth');
    expect(OUTLINE_EDGE_WGSL).toContain('faint');
    expect(OUTLINE_MASK_WGSL).toContain('viewProj');
  });
});

// --- the helper pass records the outline only with something selected (fake GPU) -------------

vi.stubGlobal('GPUBufferUsage', { VERTEX: 32, COPY_DST: 8, UNIFORM: 64 });
vi.stubGlobal('GPUTextureUsage', { RENDER_ATTACHMENT: 16, TEXTURE_BINDING: 4, COPY_DST: 2 });

function fakeGpu() {
  const labels: string[] = [];
  const obj = () => ({ destroy() {}, createView: () => ({}), getBindGroupLayout: () => ({}) });
  const device = {
    queue: { writeBuffer() {}, copyExternalImageToTexture() {} },
    createBuffer: (d: { size: number }) => ({ ...obj(), size: d.size }),
    createTexture: (d: { size: number[] }) => ({ ...obj(), width: d.size[0], height: d.size[1] }),
    createShaderModule: obj,
    createRenderPipeline: obj,
    createBindGroup: obj,
    createSampler: obj,
  } as unknown as GPUDevice;
  const rp = new Proxy({}, { get: () => () => {} });
  const encoder = {
    beginRenderPass: (d: { label: string }) => {
      labels.push(d.label);
      return rp;
    },
  } as unknown as GPUCommandEncoder;
  const tex = { format: 'bgra8unorm', width: 64, height: 32, version: 0, mip: () => ({}) };
  const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const cam = {
    viewProj: I,
    outputWidth: 64,
    outputHeight: 32,
    hasCapture: false,
    captureCameraToWorld: null,
  };
  const ctx = {
    device,
    view: { name: 'scene', camera: { cam, cameraBuffer: {} } },
    frame: { frameIndex: 1 },
    resources: { texture: () => tex },
  };
  return { labels, encoder, ctx };
}

function run(selected: string[], meshes: number) {
  const g = fakeGpu();
  const sdfDraws: number[] = [];
  const outline: HelperOutlineSource = {
    shapes: () => ({ models: new Float32Array(16 * meshes), meshes, ranges: [], sdf: new Set() }),
    drawSdf: () => {
      sdfDraws.push(1);
      return 0;
    },
  };
  const p = createHelperPass({
    views: ['scene'],
    gizmos: () => true,
    capture: () => false,
    intrinsics: () => null,
    frame: () => ({ pxPerCss: 1, lines: [], selected }),
    outline,
  });
  p.prepare!(g.ctx as never);
  p.encode!(g.encoder, g.ctx as never);
  return { labels: g.labels, sdfDraws };
}

describe('the helper pass and the selection outline (SV02e)', () => {
  it('nothing selected: no extra pass (the lines only, as before)', () => {
    expect(run([], 0).labels).toEqual(['scene helpers']);
  });

  it('a selected shape-less actor: no extra pass either', () => {
    expect(run(['light'], 0).labels).toEqual(['scene helpers']);
  });

  it('a selected mesh: the mask and the edge after the lines', () => {
    expect(run(['a'], 1).labels).toEqual(['scene helpers', 'selection mask', 'selection outline']);
  });
});
