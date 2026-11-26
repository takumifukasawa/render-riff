import { describe, expect, it } from 'vitest';
import { uvToNdc, type Intrinsics } from './conventions';
import { transform4 } from './mat4';
import {
  applyUvAffine,
  backgroundSensorUv,
  computeFit,
  firstPersonProjection,
  OUTPUT_ASPECT_16_9,
  type UvAffine,
} from './projection';

const K: Intrinsics = {
  fx: 1450,
  fy: 1450,
  cx: 948,
  cy: 731,
  referenceWidth: 1920,
  referenceHeight: 1440,
};

function ndc(m: Float64Array, p: [number, number, number]): [number, number] {
  const [x, y, , w] = transform4(m, [p[0], p[1], p[2], 1]);
  return [x / w, y / w];
}

function pixelUv(k: Intrinsics, p: [number, number, number]): [number, number] {
  return [
    (k.fx * (p[0] / -p[2]) + k.cx) / k.referenceWidth,
    (k.cy - k.fy * (p[1] / -p[2])) / k.referenceHeight,
  ];
}

// Quarter turn: display (portrait, 1440 wide x 1920 tall) uv -> sensor (landscape) uv.
// Display top-left = sensor bottom-left: su = v, sv = 1 - u.
const QUARTER: UvAffine = [0, 1, 0, -1, 0, 1];

describe('fit', () => {
  it('crop-fill 4:3 into 16:9 keeps full width and crops 25% of the height', () => {
    const f = computeFit(4 / 3, { mode: 'crop', outputAspect: OUTPUT_ASPECT_16_9 });
    expect(f.scale[0]).toBe(1);
    expect(f.scale[1]).toBeCloseTo(4 / 3, 12);
    expect(f.translate).toEqual([0, 0]);
    // visible display v range = [0.125, 0.875]
    expect(backgroundSensorUv(f, [1, 0, 0, 0, 1, 0], 0, 1)![1]).toBeCloseTo(0.125, 12);
    expect(backgroundSensorUv(f, [1, 0, 0, 0, 1, 0], 0, -1)![1]).toBeCloseTo(0.875, 12);
  });

  it('crop offset +1 shows the top edge, -1 the bottom edge', () => {
    const top = computeFit(4 / 3, { mode: 'crop', outputAspect: 16 / 9, offset: 1 });
    expect(backgroundSensorUv(top, [1, 0, 0, 0, 1, 0], 0, 1)![1]).toBeCloseTo(0, 12);
    const bottom = computeFit(4 / 3, { mode: 'crop', outputAspect: 16 / 9, offset: -1 });
    expect(backgroundSensorUv(bottom, [1, 0, 0, 0, 1, 0], 0, -1)![1]).toBeCloseTo(1, 12);
    const clamped = computeFit(4 / 3, { mode: 'crop', outputAspect: 16 / 9, offset: 5 });
    expect(clamped).toEqual(top);
  });

  it('letterbox 4:3 into 16:9 shrinks x (bars at the sides) and ignores offset', () => {
    const f = computeFit(4 / 3, { mode: 'letterbox', outputAspect: 16 / 9, offset: 1 });
    expect(f.scale[0]).toBeCloseTo(0.75, 12);
    expect(f.scale[1]).toBe(1);
    expect(f.translate).toEqual([0, 0]);
    expect(backgroundSensorUv(f, [1, 0, 0, 0, 1, 0], 0.9, 0)).toBeNull();
    expect(backgroundSensorUv(f, [1, 0, 0, 0, 1, 0], 0.75, 0)![0]).toBeCloseTo(1, 12);
  });

  it('crop of a portrait image into 16:9 crops vertically even more', () => {
    const f = computeFit(3 / 4, { mode: 'crop', outputAspect: 16 / 9 });
    expect(f.scale[1]).toBeCloseTo(16 / 9 / (3 / 4), 12);
  });
});

describe('first-person projection', () => {
  const points: [number, number, number][] = [
    [0, 0, -1],
    [0.2, 0.1, -1.5],
    [-0.35, -0.2, -2.2],
    [0.4, -0.25, -1.1],
  ];

  for (const [name, uvT, mode, offset] of [
    ['landscape crop', [1, 0, 0, 0, 1, 0] as UvAffine, 'crop', 0],
    ['landscape crop offset', [1, 0, 0, 0, 1, 0] as UvAffine, 'crop', 0.6],
    ['landscape letterbox', [1, 0, 0, 0, 1, 0] as UvAffine, 'letterbox', 0],
    ['portrait crop', QUARTER, 'crop', -0.3],
    ['portrait letterbox', QUARTER, 'letterbox', 0],
  ] as const) {
    it(`background and projection agree (${name})`, () => {
      const fp = firstPersonProjection({
        intrinsics: K,
        near: 0.05,
        far: 100,
        fit: { mode, outputAspect: 16 / 9, offset },
        uvTransform: uvT,
      });
      let inside = 0;
      for (const p of points) {
        const [x, y] = ndc(fp.proj, p);
        const bg = backgroundSensorUv(fp.fit, fp.uvTransform, x, y);
        const want = pixelUv(K, p);
        if (Math.abs(x) <= 1 && Math.abs(y) <= 1) {
          inside++;
          expect(bg).not.toBeNull();
          expect(bg![0]).toBeCloseTo(want[0], 9);
          expect(bg![1]).toBeCloseTo(want[1], 9);
        }
      }
      expect(inside).toBeGreaterThanOrEqual(2);
    });
  }

  it('portrait: display aspect is 3:4 and the sensor right edge is the display top', () => {
    const fp = firstPersonProjection({
      intrinsics: K,
      near: 0.05,
      far: 100,
      fit: { mode: 'letterbox', outputAspect: 16 / 9 },
      uvTransform: QUARTER,
    });
    expect(fp.displayAspect).toBeCloseTo(0.75, 12);
    expect(applyUvAffine(QUARTER, 0.5, 0)).toEqual([0, 0.5]); // display top centre = sensor left centre
  });

  it('crop fit with identity is the plain intrinsics projection with y scaled', () => {
    const fp = firstPersonProjection({
      intrinsics: K,
      near: 0.05,
      far: 100,
      fit: { mode: 'crop', outputAspect: 16 / 9 },
    });
    const p: [number, number, number] = [0.1, 0.2, -1];
    const s = ndc(fp.sensorProj, p);
    const o = ndc(fp.proj, p);
    expect(o[0]).toBeCloseTo(s[0], 12);
    expect(o[1]).toBeCloseTo(s[1] * (4 / 3), 12);
    expect(uvToNdc(...pixelUv(K, p))[1]).toBeCloseTo(s[1], 9);
  });
});
