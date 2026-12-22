// VI3: the lane's world transform (applied at draw time): packing, matrices, the previous-model
// rule and the WGSL of every render module.
import { describe, expect, it } from 'vitest';
import { loadShaderCompiler } from '@render-riff/shader-compiler-wasm';
import { generateLaneShaders } from './codegen';
import { POINT_CLOUD } from './effects/point-cloud';
import { TRAILS } from './effects/trails';
import { VOXELS } from './effects/voxels';
import {
  advanceLaneModel,
  createLaneModel,
  LANE_MODEL_AT,
  LANE_MODEL_FLOATS,
  laneModelNormal,
  laneModelSizeScale,
  setLaneModel,
  writeLaneModel,
} from './lane-model';
import { resolveEffect, type EffectDef } from './schema';

const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const at = (x: number) => [...I.slice(0, 12), x, 0, 0, 1];
const scale = (x: number, y: number, z: number) => [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1];
const pack = (m = createLaneModel()) => {
  const out = new Float32Array(LANE_MODEL_FLOATS);
  writeLaneModel(out, m);
  return out;
};
const mul3 = (n: readonly number[], v: readonly number[]) =>
  [0, 1, 2].map((r) => n[r]! * v[0]! + n[3 + r]! * v[1]! + n[6 + r]! * v[2]!);

describe('LaneModel uniform', () => {
  it('identity packs to exact identities (an untouched lane draws as before)', () => {
    const id3 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
    expect([...pack()]).toEqual([...I, ...I, ...id3.slice(0, 12), 1, 0, 0, 0]);
  });

  it('packs model, previous model, normal (16 B columns) and size scale at the WGSL offsets', () => {
    const m = createLaneModel();
    advanceLaneModel(m);
    setLaneModel(m, [...scale(2, 4, 1).slice(0, 12), 5, 6, 7, 1]);
    const u = pack(m);
    expect([...u.slice(12, 15)]).toEqual([5, 6, 7]);
    expect([...u.slice(LANE_MODEL_AT.prevModel, 32)]).toEqual(I);
    expect([u[32], u[37], u[42]]).toEqual([0.5, 0.25, 1]);
    expect(u[LANE_MODEL_AT.sizeScale]).toBeCloseTo(2);
  });

  it('normal matrix: perpendicular to the transformed surface, also mirrored / sheared', () => {
    const c = Math.SQRT1_2;
    // columns of (rotation about z 45 deg) x scale(1, 3, -2), plus a shear
    const m = [c, c, 0, 0, -3 * c, 3 * c, 0.4, 0, 0, 0, -2, 0, 0, 0, 0, 1];
    const lin = [m[0]!, m[1]!, m[2]!, m[4]!, m[5]!, m[6]!, m[8]!, m[9]!, m[10]!];
    const axes = [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ];
    const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i]!, 0);
    axes.forEach((n, i) => {
      const nw = mul3(laneModelNormal(m), n);
      axes.forEach((t, j) => {
        const d = dot(nw, mul3(lin, t));
        if (i === j)
          expect(d).toBeGreaterThan(0.01); // still outward
        else expect(d).toBeCloseTo(0);
      });
    });
  });

  it('zero scales stay finite; the size scale is the geometric mean', () => {
    for (const s of [scale(0, 0, 0), scale(1, 0, 1), scale(0, 0, 2), scale(1e-20, 1, 1)]) {
      const m = createLaneModel();
      setLaneModel(m, s);
      expect([...pack(m)].every(Number.isFinite), String(s)).toBe(true);
    }
    expect(laneModelNormal(scale(0, 0, 0))).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    expect(laneModelNormal(scale(1, 0, 1))).toEqual([0, 0, 0, 0, 1, 0, 0, 0, 0]);
    expect(laneModelSizeScale(scale(1, 8, 1))).toBeCloseTo(2);
    expect(laneModelSizeScale(I)).toBe(1);
  });

  it('previous model: follows until drawn, then the model of the last submitted frame', () => {
    const m = createLaneModel();
    expect(setLaneModel(m, at(1))).toBe(true);
    expect(m.prev[12]).toBe(1); // placed before its first frame: no velocity
    expect(setLaneModel(m, at(1))).toBe(false);
    expect(advanceLaneModel(m)).toBe(false); // frame 1
    setLaneModel(m, at(2));
    setLaneModel(m, at(3)); // two writes in one frame
    expect([m.prev[12], m.model[12]]).toEqual([1, 3]);
    expect(advanceLaneModel(m)).toBe(true); // frame 2
    expect(m.prev[12]).toBe(3); // still from here: zero velocity
    expect(advanceLaneModel(m)).toBe(false);
  });

  it('ignores a non-finite matrix', () => {
    const m = createLaneModel();
    expect(setLaneModel(m, at(NaN))).toBe(false);
    expect(setLaneModel(m, at(1e300))).toBe(false);
    expect([...m.model]).toEqual(I);
  });
});

describe('render modules use the lane transform', () => {
  const withRender = (module: string): EffectDef => ({
    ...structuredClone(POINT_CLOUD),
    render: [{ id: 'out', module }],
  });
  const gen = (d: EffectDef) => generateLaneShaders(resolveEffect(d));
  const valid = (code: string) =>
    expect(loadShaderCompiler().validateWgsl(code).message).toBeNull();

  it('OutputPoint / OutputFreePoint: the position only', () => {
    for (const id of ['OutputPoint', 'OutputFreePoint']) {
      const { render } = gen(withRender(id));
      valid(render);
      expect(render).toContain('cam.viewProj * vfxWorld(pt.position.xyz)');
      expect(render, id).not.toContain('* xf.sizeScale');
    }
    expect(gen(withRender('OutputFreePoint')).render).toContain('length(pt.velocity.xyz)');
  });

  it('OutputQuad / OutputStrip: position, and the width x size scale', () => {
    const quad = gen(withRender('OutputQuad')).render;
    valid(quad);
    expect(quad).toContain('cam.view * vfxWorld(pt.position.xyz)');
    expect(quad).toMatch(/let half = 0\.5 \* pt\.attrib\.x \* P\(\d+u\) \* xf\.sizeScale;/);
    const strip = gen(TRAILS).trails!.render;
    valid(strip);
    expect(strip).toContain('cam.view * vfxWorld(pa.position.xyz)');
    expect(strip).toContain('cam.view * vfxWorld(pb.position.xyz)');
    expect(strip).toMatch(/let width = mix\(.*\) \* xf\.sizeScale;/);
  });

  it('OutputMesh: local snap, normal matrix, velocity through the previous model', () => {
    const s = gen(VOXELS);
    for (const code of [s.render, s.renderLit!]) {
      valid(code);
      expect(code).toContain('let center = vfxSnapToGrid(pt.position.xyz,');
      expect(code).toContain('o.normal = vfxNormal(MESH_NRM[vi / 3u]);');
    }
    expect(s.render).toContain('cam.viewProj * vfxWorld(center + MESH_POS[vi] * scale)');
    // the lit vertex stage is the shadow map's too
    expect(s.renderLit).toContain('o.pos = cam.viewProj * vfxWorld(local);');
    expect(s.renderLit).toContain('o.prevClip = cam.prevViewProj * vfxPrevWorld(local);');
  });

  it('the simulation kernels do not know it', () => {
    for (const d of [POINT_CLOUD, VOXELS, TRAILS]) {
      const s = gen(d);
      const t = s.trails;
      for (const code of [
        s.prepare,
        s.post,
        s.spawn,
        s.finalize,
        t?.consume,
        t?.sweep,
        t?.evPrepare,
      ])
        expect(code ?? '').not.toMatch(/LaneModel|\bxf\b/);
    }
  });
});
