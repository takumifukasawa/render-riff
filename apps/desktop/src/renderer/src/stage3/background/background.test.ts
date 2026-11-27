import { describe, expect, it } from 'vitest';
import {
  perspectiveFov,
  unprojectCamera,
  inverseProjectionVec4,
  type Intrinsics,
} from '../camera/conventions';
import { transform4, transformPoint, identity, lookAtCameraToWorld, invert } from '../camera/mat4';
import { backgroundSensorUv, firstPersonProjection, type UvAffine } from '../camera/projection';
import { placeCubeInFront, cubeVertices, CUBE_VERTEX_COUNT, CUBE_VERTEX_FLOATS } from './cube';
import {
  backgroundDepth,
  clipDepthToMetric,
  FAR_DEPTH,
  isUsableDepth,
  metricToClipDepth,
  nearestTexel,
} from './depth';
import {
  BACKGROUND_PARAMS,
  createBackgroundParams,
  nextDebugMode,
  packBackgroundParams,
} from './params';
import { fillThreshold, hash01, keepPixel, pcgHash } from './stochastic';
import { getParam, paramValues, setParamNormalized } from '@render-riff/params';

const K: Intrinsics = {
  fx: 1450,
  fy: 1450,
  cx: 948,
  cy: 731,
  referenceWidth: 1920,
  referenceHeight: 1440,
};
const NEAR = 0.05;
const FAR = 100;
const QUARTER: UvAffine = [0, 1, 0, -1, 0, 1];

function clip(m: Float64Array, p: [number, number, number]): [number, number, number, number] {
  return transform4(m, [p[0], p[1], p[2], 1]);
}

describe('metric -> clip depth', () => {
  const fp = firstPersonProjection({
    intrinsics: K,
    near: NEAR,
    far: FAR,
    fit: { mode: 'crop', outputAspect: 16 / 9 },
  });

  it('near -> 0, far -> 1, closed form far(d - n) / ((f - n) d)', () => {
    expect(metricToClipDepth(fp.proj, NEAR)).toBeCloseTo(0, 12);
    expect(metricToClipDepth(fp.proj, FAR)).toBeCloseTo(1, 12);
    for (const d of [0.1, 0.5, 1, 2.5, 7]) {
      expect(metricToClipDepth(fp.proj, d)).toBeCloseTo(
        (FAR * (d - NEAR)) / ((FAR - NEAR) * d),
        12,
      );
    }
  });

  it('round trip with clipDepthToMetric (also for the free-camera perspective)', () => {
    const free = perspectiveFov(40, 16 / 9, NEAR, FAR);
    for (const m of [fp.proj, fp.sensorProj, free]) {
      for (const d of [0.06, 0.3, 1.2, 3.3, 42]) {
        expect(clipDepthToMetric(m, metricToClipDepth(m, d))).toBeCloseTo(d, 9);
      }
    }
  });

  it('equals the depth the CG pass gets for the unprojected LiDAR point (fit + orientation)', () => {
    for (const [uvT, mode, offset] of [
      [[1, 0, 0, 0, 1, 0] as UvAffine, 'crop', 0.4],
      [[1, 0, 0, 0, 1, 0] as UvAffine, 'letterbox', 0],
      [QUARTER, 'crop', -0.3],
    ] as const) {
      const p = firstPersonProjection({
        intrinsics: K,
        near: NEAR,
        far: FAR,
        fit: { mode, outputAspect: 16 / 9, offset },
        uvTransform: uvT,
      });
      const inv = inverseProjectionVec4(K);
      for (const [u, v, d] of [
        [0.5, 0.5, 1],
        [0.3, 0.6, 1.7],
        [0.62, 0.41, 0.8],
      ] as const) {
        // LiDAR sample at sensor uv -> camera point (Rcam4 unprojection)
        const cp = unprojectCamera(inv, u, v, d);
        const [x, y, z, w] = clip(p.proj, cp);
        // the CG fragment at that point has depth z/w ...
        expect(metricToClipDepth(p.proj, d)).toBeCloseTo(z / w, 9);
        // ... and the background pixel there samples the same sensor uv
        const s = backgroundSensorUv(p.fit, p.uvTransform, x / w, y / w);
        expect(s).not.toBeNull();
        expect(s![0]).toBeCloseTo(u, 9);
        expect(s![1]).toBeCloseTo(v, 9);
      }
    }
  });

  it('nearest texel of the 256x192 depth map', () => {
    expect(nearestTexel(0, 0, 256, 192)).toEqual([0, 0]);
    expect(nearestTexel(1, 1, 256, 192)).toEqual([255, 191]);
    expect(nearestTexel(0.5, 0.5, 256, 192)).toEqual([128, 96]);
    expect(nearestTexel(-0.2, 1.3, 256, 192)).toEqual([0, 191]);
  });
});

describe('missing-depth rule', () => {
  const proj = firstPersonProjection({
    intrinsics: K,
    near: NEAR,
    far: FAR,
    fit: { mode: 'crop', outputAspect: 16 / 9 },
  }).proj;
  const base = {
    proj,
    depth: 1.5,
    confidence: 2,
    minConfidence: 1,
    firstPersonWeight: 1,
    depthMinWeight: 0.999,
  };

  it('0 / negative / NaN / inf / low confidence are unusable', () => {
    for (const d of [0, -1, NaN, Infinity, -Infinity]) expect(isUsableDepth(d, 2, 0)).toBe(false);
    expect(isUsableDepth(1, 0, 1)).toBe(false);
    expect(isUsableDepth(1, 1, 1)).toBe(true);
    expect(isUsableDepth(1, 0, 0)).toBe(true);
  });

  it('missing -> FAR (never occludes), usable -> projected depth', () => {
    expect(backgroundDepth(base)).toBeCloseTo(metricToClipDepth(proj, 1.5), 12);
    expect(backgroundDepth({ ...base, depth: 0 })).toBe(FAR_DEPTH);
    expect(backgroundDepth({ ...base, depth: NaN })).toBe(FAR_DEPTH);
    expect(backgroundDepth({ ...base, confidence: 0 })).toBe(FAR_DEPTH);
  });

  it('out of range clamps: nearer than near -> 0, beyond far -> 1', () => {
    expect(backgroundDepth({ ...base, depth: 0.01 })).toBe(0);
    expect(backgroundDepth({ ...base, depth: 500 })).toBe(1);
  });

  it('not first person -> FAR everywhere', () => {
    expect(backgroundDepth({ ...base, firstPersonWeight: 0.5 })).toBe(FAR_DEPTH);
    expect(backgroundDepth({ ...base, firstPersonWeight: 0 })).toBe(FAR_DEPTH);
    expect(backgroundDepth({ ...base, firstPersonWeight: 0.5, depthMinWeight: 0.4 })).toBeLessThan(
      1,
    );
  });
});

describe('stochastic transparency', () => {
  it('pcg hash matches reference values and hash01 is in [0, 1)', () => {
    // reference: PCG-RXS-M-XS on u32 (computed with BigInt below)
    const ref = (v: number) => {
      const M = 0xffffffffn;
      const s = (BigInt(v) * 747796405n + 2891336453n) & M;
      const w = (((s >> ((s >> 28n) + 4n)) ^ s) * 277803737n) & M;
      return Number((w >> 22n) ^ w);
    };
    for (const v of [0, 1, 2, 12345, 0xffffffff, 2 ** 31]) expect(pcgHash(v)).toBe(ref(v));
    for (let i = 0; i < 1000; i++) {
      const h = hash01(i % 37, Math.floor(i / 37), 3);
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThan(1);
    }
  });

  it('threshold = lerp(backFill, frontFill, mask) * fade', () => {
    expect(fillThreshold(0, 0.9, 0.2)).toBeCloseTo(0.2, 12);
    expect(fillThreshold(1, 0.9, 0.2)).toBeCloseTo(0.9, 12);
    expect(fillThreshold(0.5, 0.9, 0.2)).toBeCloseTo(0.55, 12);
    expect(fillThreshold(1, 0.9, 0.2, 0.5)).toBeCloseTo(0.45, 12);
    expect(fillThreshold(3, 1, 0, 2)).toBe(1); // clamped
  });

  it('fill 0 discards every pixel, fill 1 keeps every pixel', () => {
    for (let i = 0; i < 500; i++) {
      const h = hash01(i, i * 7, 0);
      expect(keepPixel(h, 0)).toBe(false);
      expect(keepPixel(h, 1)).toBe(true);
    }
  });

  it('kept fraction over a tile follows the threshold (person and background independent)', () => {
    const W = 128;
    const H = 96;
    for (const [front, back] of [
      [1, 0.25],
      [0.3, 0.8],
    ] as const) {
      let keptPerson = 0;
      let keptBack = 0;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const person = x < W / 2;
          const t = fillThreshold(person ? 1 : 0, front, back);
          if (keepPixel(hash01(x, y), t)) {
            if (person) keptPerson++;
            else keptBack++;
          }
        }
      }
      const n = (W * H) / 2;
      expect(keptPerson / n).toBeCloseTo(front, 1);
      expect(keptBack / n).toBeCloseTo(back, 1);
    }
  });
});

describe('params', () => {
  it('defaults come from the declarations; normalised setter maps and rounds', () => {
    const p = createBackgroundParams();
    for (const d of BACKGROUND_PARAMS.params) expect(getParam(p, d.id)).toBe(d.default);
    expect(paramValues(p)).toEqual({
      frontFill: 1,
      backFill: 1,
      minConfidence: 1,
      depthMinWeight: 0.999,
      debug: 'off',
    });
    setParamNormalized(p, 'frontFill', 0.25);
    expect(getParam(p, 'frontFill')).toBe(0.25);
    setParamNormalized(p, 'minConfidence', 0.8);
    expect(getParam(p, 'minConfidence')).toBe(2);
    setParamNormalized(p, 'backFill', 7);
    expect(getParam(p, 'backFill')).toBe(1);
    // the fills are what the default MIDI targets drive (midi/targets.config.json)
    expect(BACKGROUND_PARAMS.get('frontFill')?.midi).toBe(true);
    expect(BACKGROUND_PARAMS.get('debug')?.midi).toBeFalsy();
  });

  it('packs 32 bytes and cycles debug modes', () => {
    const p = createBackgroundParams({ debug: 'occlusion' });
    const buf = packBackgroundParams(paramValues(p), 9);
    expect(buf.byteLength).toBe(32);
    expect(Array.from(new Float32Array(buf, 0, 4))).toEqual([1, 1, 1, Math.fround(0.999)]);
    expect(Array.from(new Uint32Array(buf, 16, 2))).toEqual([2, 9]);
    expect(nextDebugMode('off')).toBe('depth');
    expect(nextDebugMode('points')).toBe('off');
  });
});

describe('occlusion cube', () => {
  it('sits `distance` ahead of the camera, upright, facing it', () => {
    const c2w = lookAtCameraToWorld([1, 1.4, 2], [1, 1.4, 0]);
    const m = placeCubeInFront(c2w, 1, 0.3);
    const centre = transformPoint(m, [0, 0, 0]);
    expect(centre[0]).toBeCloseTo(1, 9);
    expect(centre[1]).toBeCloseTo(1.4, 9);
    expect(centre[2]).toBeCloseTo(1, 9);
    // +Y of the cube stays world up, size 0.3
    const top = transformPoint(m, [0, 0.5, 0]);
    expect(top[1] - centre[1]).toBeCloseTo(0.15, 9);
    // seen from the camera, the cube is straight ahead
    const inCam = transformPoint(invert(c2w), centre);
    expect(inCam[0]).toBeCloseTo(0, 9);
    expect(inCam[2]).toBeCloseTo(-1, 9);
  });

  it('tilted camera: still upright, yaw follows the horizontal forward', () => {
    const c2w = lookAtCameraToWorld([0, 1.5, 0], [2, 0.5, 0]); // looking +X and down
    const m = placeCubeInFront(c2w, 2, 1);
    const up = transformPoint(m, [0, 1, 0]);
    const c = transformPoint(m, [0, 0, 0]);
    expect(up[0] - c[0]).toBeCloseTo(0, 9);
    expect(up[1] - c[1]).toBeCloseTo(1, 9);
    // cube -Z face looks along the camera's horizontal forward (+X)
    const fwd = transformPoint(m, [0, 0, -1]);
    expect(fwd[0] - c[0]).toBeCloseTo(1, 9);
    expect(placeCubeInFront(identity(), 1, 1)[12]).toBeCloseTo(0, 12);
  });

  it('36 outward, counter-clockwise vertices', () => {
    const v = cubeVertices();
    expect(v.length).toBe(CUBE_VERTEX_COUNT * CUBE_VERTEX_FLOATS);
    for (let t = 0; t < 12; t++) {
      const p = (k: number) => {
        const o = (t * 3 + k) * CUBE_VERTEX_FLOATS;
        return [v[o]!, v[o + 1]!, v[o + 2]!];
      };
      const [a, b, c] = [p(0), p(1), p(2)];
      const e1 = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
      const e2 = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
      const n = [
        e1[1]! * e2[2]! - e1[2]! * e2[1]!,
        e1[2]! * e2[0]! - e1[0]! * e2[2]!,
        e1[0]! * e2[1]! - e1[1]! * e2[0]!,
      ];
      const o = t * 3 * CUBE_VERTEX_FLOATS;
      const dotN = n[0]! * v[o + 3]! + n[1]! * v[o + 4]! + n[2]! * v[o + 5]!;
      expect(dotN).toBeGreaterThan(0);
      for (const q of [a, b, c]) for (const x of q) expect(Math.abs(x)).toBeCloseTo(0.5, 12);
    }
  });
});
