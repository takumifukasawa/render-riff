import { describe, expect, it } from 'vitest';
import { BLOCKS } from './blocks';
import { generateLaneShaders } from './codegen';
import {
  buildCurveLut,
  curveParamNames,
  curveParams,
  evalCurve,
  sampleCurveLut,
  VFX_CURVE_SAMPLES,
} from './curve';
import { BUILTIN_EFFECT_LIST } from './effects';
import { VOXELS } from './effects/voxels';
import type { CurveKey } from './curve';

/** The Voxels size-over-life curve (vfx/voxels.vfx.json, SetSizeOverLife). */
const VOXELS_SIZE_CURVE: readonly CurveKey[] = [
  { t: 0, v: 1 },
  { t: 0.6, v: 0.8 },
  { t: 1, v: 0 },
];
import { DEFAULT_LANE_CONFIG, effectForLane, parseLaneConfig } from './lanes';
import {
  AMBIENT,
  CUBE_MESH,
  KEY_INTENSITY,
  lambert,
  meshInstance,
  MESH_INSTANCE_FLOATS,
  packMeshInstances,
  snapToGrid,
  snapVec3,
} from './mesh';
import { effectModules, resolveEffect, VFX_PARAM_SLOTS } from './schema';

describe('snap to grid', () => {
  it('snaps to the centre of the cell (floor + half a cell), also for negatives', () => {
    expect(snapToGrid(0.0123, 0.01)).toBeCloseTo(0.015, 6);
    expect(snapToGrid(0.0, 0.01)).toBeCloseTo(0.005, 6);
    expect(snapToGrid(-0.0001, 0.01)).toBeCloseTo(-0.005, 6);
    expect(snapToGrid(-0.0123, 0.01)).toBeCloseTo(-0.015, 6);
    expect(snapToGrid(1.2345, 0.5)).toBeCloseTo(1.25, 6);
  });

  it('is idempotent and constant inside a cell', () => {
    for (const p of [0.003, 0.0149, -0.021, 3.14159]) {
      const s = snapToGrid(p, 0.01);
      expect(snapToGrid(s, 0.01)).toBeCloseTo(s, 6);
      expect(Math.abs(s - p)).toBeLessThanOrEqual(0.005 + 1e-9);
    }
    expect(snapToGrid(0.011, 0.01)).toBe(snapToGrid(0.0199, 0.01));
  });

  it('cell <= 0 or non-finite = off; vec3 snaps per axis', () => {
    expect(snapToGrid(0.0123, 0)).toBe(0.0123);
    expect(snapToGrid(0.0123, -1)).toBe(0.0123);
    expect(snapToGrid(0.0123, Number.NaN)).toBe(0.0123);
    const v = snapVec3([0.012, -0.012, 0.5], 0.01);
    expect(v[0]).toBeCloseTo(0.015, 6);
    expect(v[1]).toBeCloseTo(-0.015, 6);
    expect(v[2]).toBeCloseTo(0.505, 6);
  });
});

describe('curve LUT', () => {
  const keys = [
    { t: 1, v: 0 },
    { t: 0, v: 1 },
    { t: 0.6, v: 0.8 },
  ];

  it('evaluates piecewise linearly, sorts keys, clamps outside', () => {
    expect(evalCurve(keys, 0)).toBe(1);
    expect(evalCurve(keys, 0.3)).toBeCloseTo(0.9, 9);
    expect(evalCurve(keys, 0.6)).toBeCloseTo(0.8, 9);
    expect(evalCurve(keys, 0.8)).toBeCloseTo(0.4, 9);
    expect(evalCurve(keys, 2)).toBe(0);
    expect(evalCurve(keys, -1)).toBe(1);
    expect(evalCurve([], 0.5)).toBe(0);
  });

  it('bakes N samples at t = i / (n - 1) with exact end points', () => {
    const lut = buildCurveLut(keys);
    expect(lut).toHaveLength(VFX_CURVE_SAMPLES);
    expect(lut[0]).toBe(1);
    expect(lut[VFX_CURVE_SAMPLES - 1]).toBe(0);
    expect(lut[3]).toBeCloseTo(evalCurve(keys, 3 / 7), 9);
    expect(buildCurveLut([{ t: 0, v: 2 }], 3)).toEqual([2, 2, 2]);
  });

  it('samples the LUT linearly and clamps t (mirror of blk_SizeOverLife)', () => {
    const lut = [0, 1, 2, 3, 4, 5, 6, 7];
    expect(sampleCurveLut(lut, 0)).toBe(0);
    expect(sampleCurveLut(lut, 1)).toBe(7);
    expect(sampleCurveLut(lut, 0.5)).toBeCloseTo(3.5, 9);
    expect(sampleCurveLut(lut, 1 / 14)).toBeCloseTo(0.5, 9);
    expect(sampleCurveLut(lut, -3)).toBe(0);
    expect(sampleCurveLut(lut, 9)).toBe(7);
  });

  it('node params k0..k7 carry the LUT and match the SizeOverLife block', () => {
    const p = curveParams(VOXELS_SIZE_CURVE);
    expect(Object.keys(p)).toEqual(curveParamNames());
    expect(Object.keys(p)).toHaveLength(8);
    const block = BLOCKS.get('SizeOverLife')!;
    expect(block.params.map((q) => q.name)).toEqual(['size', ...curveParamNames()]);
    const lutFromNode = curveParamNames().map(
      (n) => VOXELS.update.find((x) => x.id === 'size')!.params![n],
    );
    expect(lutFromNode).toEqual(buildCurveLut(VOXELS_SIZE_CURVE));
  });
});

describe('mesh + instance data', () => {
  it('cube: 36 verts, outward CCW triangles, one normal per triangle, unit extent', () => {
    expect(CUBE_MESH.positions).toHaveLength(36);
    expect(CUBE_MESH.normals).toHaveLength(12);
    for (let t = 0; t < 12; t++) {
      const a = CUBE_MESH.positions[t * 3]!;
      const b = CUBE_MESH.positions[t * 3 + 1]!;
      const c = CUBE_MESH.positions[t * 3 + 2]!;
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const n = [
        u[1]! * v[2]! - u[2]! * v[1]!,
        u[2]! * v[0]! - u[0]! * v[2]!,
        u[0]! * v[1]! - u[1]! * v[0]!,
      ];
      const want = CUBE_MESH.normals[t]!;
      expect(n[0]! * want[0] + n[1]! * want[1] + n[2]! * want[2]).toBeGreaterThan(0.9);
      // the face lies on the plane at +-0.5 along its normal
      expect(a[0] * want[0] + a[1] * want[1] + a[2] * want[2]).toBeCloseTo(0.5, 9);
    }
    for (const p of CUBE_MESH.positions) for (const x of p) expect(Math.abs(x)).toBe(0.5);
  });

  it('Lambert: ambient on the dark side, brighter facing the key light', () => {
    expect(lambert([0, -1, 0])).toBeCloseTo(AMBIENT, 9);
    expect(lambert([0, 1, 0])).toBeGreaterThan(lambert([0, -1, 0]));
    expect(lambert([0, 1, 0])).toBeLessThanOrEqual(AMBIENT + KEY_INTENSITY);
  });

  // AoS particle (16 floats): position(xyz,age) velocity(xyz,life) color(rgba) attrib(size,seed,0,0)
  const particle = (x: number, y: number, z: number, size: number, rgba: number[]) => [
    x,
    y,
    z,
    0.1,
    0,
    0,
    0,
    0.4,
    ...rgba,
    size,
    0.5,
    0,
    0,
  ];

  it('derives centre (snapped), scale and colour from the particle', () => {
    const arr = new Float32Array(particle(0.0123, -0.0123, 0.5, 0.01, [0.2, 0.4, 0.6, 1]));
    const m = meshInstance(arr, 0, { cell: 0.01, sizeScale: 2 });
    expect(m.center[0]).toBeCloseTo(0.015, 5);
    expect(m.center[1]).toBeCloseTo(-0.015, 5);
    expect(m.center[2]).toBeCloseTo(0.505, 5);
    expect(m.scale).toBeCloseTo(0.02, 6);
    expect(m.color.map((c) => Math.round(c * 10) / 10)).toEqual([0.2, 0.4, 0.6, 1]);
    expect(meshInstance(arr, 0, { cell: 0, sizeScale: 1 }).center[0]).toBeCloseTo(0.0123, 6);
  });

  it('packs alive particles through the slot list: centre xyz, scale, rgba', () => {
    const all = new Float32Array([
      ...particle(1, 2, 3, 0.1, [1, 0, 0, 1]),
      ...particle(4, 5, 6, 0.2, [0, 1, 0, 0.5]),
      ...particle(7, 8, 9, 0.3, [0, 0, 1, 1]),
    ]);
    const out = packMeshInstances(all, [2, 0], 2, { cell: 0, sizeScale: 1 });
    expect(out).toHaveLength(2 * MESH_INSTANCE_FLOATS);
    expect(Array.from(out.subarray(0, 8)).map((v) => Math.round(v * 100) / 100)).toEqual([
      7, 8, 9, 0.3, 0, 0, 1, 1,
    ]);
    expect(Array.from(out.subarray(8, 16)).map((v) => Math.round(v * 100) / 100)).toEqual([
      1, 2, 3, 0.1, 1, 0, 0, 1,
    ]);
    expect(packMeshInstances(all, [], 0, { cell: 0, sizeScale: 1 })).toHaveLength(0);
  });
});

describe('Voxels effect', () => {
  it('is valid, fits the param slots, and carries the LiMixer values', () => {
    const e = resolveEffect(VOXELS);
    expect(e.def.capacity).toBe(8192);
    expect(e.emitter.raw['rate']).toBe(20_000);
    expect(e.emitter.raw['trigger']).toBe('rate');
    expect(e.render.block.id).toBe('OutputMesh');
    expect(e.update.map((n) => n.id)).toEqual(['accel', 'drag', 'turb', 'size', 'age']);
    const turb = e.update.find((n) => n.id === 'turb')!;
    expect([turb.raw['strength'], turb.raw['frequency'], turb.raw['octaves']]).toEqual([4, 10, 6]);
    const used = effectModules(e).reduce((s, n) => s + Object.keys(n.slots).length, 0);
    expect(used).toBeLessThanOrEqual(VFX_PARAM_SLOTS);
  });

  it('is a registered lane, default off', () => {
    expect(DEFAULT_LANE_CONFIG.lanes.map((l) => l.effect)).toContain('voxels');
    expect(BUILTIN_EFFECT_LIST).toContain(VOXELS);
    expect(parseLaneConfig(DEFAULT_LANE_CONFIG).ok).toBe(true);
    expect(
      effectForLane({ effect: 'voxels', params: { out: { snapCell: 0.02 } } }).render.raw[
        'snapCell'
      ],
    ).toBe(0.02);
  });

  it('codegen: opaque mesh output with 36 verts, snap + lit fragment; blocks wired in order', () => {
    const g = generateLaneShaders(resolveEffect(VOXELS));
    expect(g.output).toEqual({ kind: 'mesh', blend: 'alpha', vertsPerParticle: 36 });
    expect(g.render).toContain('vfxSnapToGrid(pt.position.xyz');
    expect(g.render).toContain('MESH_POS[vi]');
    expect(g.render).toContain('KEY_DIR');
    const s = g.spawn;
    expect(s.indexOf('blk_SetLifetimePow(&pt')).toBeLessThan(s.indexOf('blk_SnapToGrid(&pt'));
    expect(s).toContain('fn vfxSnapToGrid');
    const p = g.post;
    const order = [
      'blk_Drag(&pt',
      'blk_Turbulence(&pt',
      'blk_SizeOverLife(&pt',
      'blk_AgeAndKill(&pt',
    ].map((k) => p.indexOf(k));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('Turbulence has octaves (default 1 keeps the old single-octave behaviour)', () => {
    expect(BLOCKS.get('Turbulence')!.params.find((p) => p.name === 'octaves')?.default).toBe(1);
    expect(BLOCKS.get('Turbulence')!.wgsl).toContain('for (var o = 0u; o < n; o++)');
  });
});
