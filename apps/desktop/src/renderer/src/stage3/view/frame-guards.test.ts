import { describe, expect, it } from 'vitest';
import { clampTargetSize, shouldDropFrame } from './frame-guards';

describe('shouldDropFrame (F301-3)', () => {
  const live = { hasRgb: true, hasDepth: true };
  it('applies a complete frame', () => {
    expect(shouldDropFrame({ ...live, rgbOk: true, depthOk: true })).toBe(false);
  });
  it('drops a frame without usable depth once a depth texture is live (old depth + new pose)', () => {
    expect(shouldDropFrame({ ...live, rgbOk: true, depthOk: false })).toBe(true);
  });
  it('drops a frame whose RGB failed to decode once an RGB texture is live', () => {
    expect(shouldDropFrame({ ...live, rgbOk: false, depthOk: true })).toBe(true);
  });
  it('a stream that never had depth / RGB keeps publishing poses', () => {
    expect(shouldDropFrame({ hasRgb: true, hasDepth: false, rgbOk: true, depthOk: false })).toBe(
      false,
    );
    expect(shouldDropFrame({ hasRgb: false, hasDepth: false, rgbOk: false, depthOk: false })).toBe(
      false,
    );
  });
});

describe('clampTargetSize (F301-8)', () => {
  it('clamps each axis to maxTextureDimension2D', () => {
    expect(clampTargetSize(7680, 4320, 8192)).toEqual([7680, 4320]);
    expect(clampTargetSize(16384, 9000, 8192)).toEqual([8192, 8192]);
    expect(clampTargetSize(0, 5, 8192)).toEqual([1, 5]);
    expect(clampTargetSize(100, 100, undefined)).toEqual([100, 100]);
  });
});
