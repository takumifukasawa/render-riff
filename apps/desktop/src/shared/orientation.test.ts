import { describe, expect, it } from 'vitest';
import {
  DISPLAY_TRANSFORMS,
  IDENTITY_UV,
  applyAffine,
  canvasTransform,
  fromCgAffine,
  invertAffine,
  orientationUvTransform,
  uprightSize,
} from './orientation';

const close = (a: number[], b: number[]) => a.forEach((x, i) => expect(x).toBeCloseTo(b[i]!, 9));

/** Upright output corners (top-left, top-right, bottom-left) -> where they sample the sensor image. */
const corners = (o: Parameters<typeof orientationUvTransform>[0]) => {
  const m = orientationUvTransform(o);
  return [applyAffine(m, 0, 0), applyAffine(m, 1, 0), applyAffine(m, 0, 1)];
};

describe('orientationUvTransform', () => {
  it('unknown orientation = identity', () => {
    expect(orientationUvTransform({})).toEqual(IDENTITY_UV);
  });

  it('landscapeRight is the sensor image as sent', () => {
    expect(corners({ orientation: 'landscapeRight' })).toEqual([
      [0, 0],
      [1, 0],
      [0, 1],
    ]);
  });

  it('landscapeLeft is rotated 180 degrees', () => {
    const c = corners({ orientation: 'landscapeLeft' });
    close(c[0]!, [1, 1]);
    close(c[1]!, [0, 1]);
    close(c[2]!, [1, 0]);
  });

  it('portrait: upright top-left shows the sensor bottom-left (image rotated 90 deg cw)', () => {
    const c = corners({ orientation: 'portrait' });
    close(c[0]!, [0, 1]);
    close(c[1]!, [0, 0]);
    close(c[2]!, [1, 1]);
  });

  it('portraitUpsideDown: upright top-left shows the sensor top-right (rotated 90 deg ccw)', () => {
    const c = corners({ orientation: 'portraitUpsideDown' });
    close(c[0]!, [1, 0]);
    close(c[1]!, [1, 1]);
    close(c[2]!, [0, 0]);
  });

  it('is the inverse of the ARKit displayTransform for every orientation', () => {
    for (const [o, d] of Object.entries(DISPLAY_TRANSFORMS)) {
      const inv = orientationUvTransform({ orientation: o as keyof typeof DISPLAY_TRANSFORMS });
      const fwd = fromCgAffine(d);
      for (const [u, v] of [
        [0.25, 0.75],
        [0.9, 0.1],
      ] as const) {
        const [x, y] = applyAffine(fwd, u, v);
        close(applyAffine(inv, x, y), [u, v]);
      }
    }
  });

  it('falls back to displayTransform when orientation is absent; garbage -> identity', () => {
    expect(orientationUvTransform({ displayTransform: [0, 1, -1, 0, 1, 0] })).toEqual(
      orientationUvTransform({ orientation: 'portrait' }),
    );
    expect(orientationUvTransform({ displayTransform: [0, 0, 0, 0, 0, 0] })).toEqual(IDENTITY_UV);
    expect(orientationUvTransform({ displayTransform: [1, 2] })).toEqual(IDENTITY_UV);
  });

  it('invertAffine rejects singular maps', () => {
    expect(invertAffine([0, 0, 0, 0, 0, 0])).toBeNull();
  });

  it('uprightSize swaps for portrait only', () => {
    expect(uprightSize(orientationUvTransform({ orientation: 'portrait' }), 8, 6)).toEqual([6, 8]);
    expect(uprightSize(orientationUvTransform({ orientation: 'landscapeLeft' }), 8, 6)).toEqual([
      8, 6,
    ]);
  });

  it('canvasTransform maps sensor pixels to the upright canvas', () => {
    // 8x6 sensor image, portrait: sensor top-left pixel (0,0) -> upright top-right (6,0).
    const uv = orientationUvTransform({ orientation: 'portrait' });
    const [a, b, c, d, e, f] = canvasTransform(uv, 8, 6, 6, 8);
    const map = (x: number, y: number) => [a * x + c * y + e, b * x + d * y + f];
    close(map(0, 0), [6, 0]);
    close(map(8, 0), [6, 8]);
    close(map(0, 6), [0, 0]);
  });
});
