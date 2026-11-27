import { describe, expect, it } from 'vitest';
import { projectionFromIntrinsics } from '../camera/conventions';
import { invert, mat4, multiply, transform4 } from '../camera/mat4';
import {
  addAxes,
  addFrustum,
  addGrid,
  frustumCorners,
  createLineBuilder,
  vertexCountLineBuilder,
  toFloat32LineBuilder,
} from './geometry';

const K = { fx: 212, fy: 212, cx: 130, cy: 94, referenceWidth: 256, referenceHeight: 192 };
// prettier-ignore
const C2W = mat4([
  Math.cos(0.4), 0, -Math.sin(0.4), 0,
  0, 1, 0, 0,
  Math.sin(0.4), 0, Math.cos(0.4), 0,
  0.2, 1.4, 0.5, 1,
]);

describe('stage-3 line geometry', () => {
  it('frustum corners project onto the image corners of the capture camera', () => {
    const viewProj = multiply(projectionFromIntrinsics(K, 0.05, 10), invert(C2W));
    const { apex, corners } = frustumCorners(C2W, K, 0.35);
    expect(apex).toEqual([0.2, 1.4, 0.5]);
    const want = [
      [-1, 1],
      [1, 1],
      [1, -1],
      [-1, -1],
    ];
    corners.forEach((c, i) => {
      const [x, y, , w] = transform4(viewProj, [c[0], c[1], c[2], 1]);
      expect(x / w).toBeCloseTo(want[i]![0]!, 9);
      expect(y / w).toBeCloseTo(want[i]![1]!, 9);
    });
  });

  it('builds axes, grid and frustum line lists (even vertex counts, hidden frustum at alpha 0)', () => {
    const b = createLineBuilder();
    addAxes(b);
    expect(vertexCountLineBuilder(b)).toBe(6);
    addGrid(b, 1, 0.5);
    expect(vertexCountLineBuilder(b)).toBe(6 + 5 * 4);
    const before = vertexCountLineBuilder(b);
    addFrustum(b, C2W, K, 0);
    expect(vertexCountLineBuilder(b)).toBe(before);
    addFrustum(b, C2W, K, 1);
    expect(vertexCountLineBuilder(b)).toBe(before + 16 + 4);
    expect(toFloat32LineBuilder(b).length).toBe(vertexCountLineBuilder(b) * 7);
  });
});
