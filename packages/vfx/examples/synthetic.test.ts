import { CAMERA_OFFSETS } from '@render-riff/gpu-pass';
import { describe, expect, it } from 'vitest';
import {
  lookAt,
  packCameraBlock,
  perspective,
  syntheticCapture,
  transformPoint,
} from './synthetic';

describe('VFX example: synthetic capture and cameras', () => {
  it('has a wall, a masked sphere in front of it and a missing-depth strip', () => {
    const c = syntheticCapture(64, 48);
    const at = (x: number, y: number) => y * c.width + x;
    expect(c.depth[at(0, 0)]).toBe(0);
    expect(c.depth[at(10, 2)]).toBeCloseTo(2.5);
    expect(c.mask[at(10, 2)]).toBe(0);
    const mid = at(32, 24);
    expect(c.mask[mid]).toBe(255);
    expect(c.depth[mid]).toBeGreaterThan(1.0);
    expect(c.depth[mid]).toBeLessThan(1.4);
    expect(c.confidence.every((v) => v === 2)).toBe(true);
  });

  it('Rcam4 unprojection of the centre pixel hits the sphere front on the -Z axis', () => {
    const c = syntheticCapture(64, 48);
    const d = c.depth[24 * 64 + 32]!;
    // s = (uv - .5) * 2 ~ 0 at the centre: camera point (p.xy * d, -d)
    expect(d).toBeCloseTo(1.05, 1);
  });

  it('perspective + lookAt put a point in front of the eye inside clip space', () => {
    const v = lookAt([0, 0, 1], [0, 0, 0]);
    const p = perspective(Math.PI / 2, 1, 0.1, 10);
    const clip = transformPoint(p, transformPoint(v, [0, 0, -1, 1]));
    const z = clip[2] / clip[3];
    expect(clip[3]).toBeCloseTo(2);
    expect(z).toBeGreaterThan(0);
    expect(z).toBeLessThan(1);
  });

  it('packs the camera block with hasCapture set', () => {
    const v = lookAt([0, 0, 1], [0, 0, 0]);
    const b = packCameraBlock(v, perspective(1, 1, 0.1, 10), [0.5, -0.4, 0, 0], 640, 360);
    expect(b[CAMERA_OFFSETS.misc / 4 + 2]).toBe(1);
    expect(
      Array.from(b.slice(CAMERA_OFFSETS.captureInvProj / 4, CAMERA_OFFSETS.captureInvProj / 4 + 4)),
    ).toEqual([0.5, Math.fround(-0.4), 0, 0]);
    expect(b[CAMERA_OFFSETS.nearFarSize / 4 + 2]).toBe(640);
  });
});
