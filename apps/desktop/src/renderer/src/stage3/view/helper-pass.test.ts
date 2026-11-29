// V401: editor-only helpers (axes, capture frustum, helper grid) are their own pass in queue
// `hud` (after encode), scene view only; the in-scene overlay pass keeps content (grid entities,
// depth test points).
import { describe, expect, it } from 'vitest';
import { rgbaOf } from './editor-palette';
import { LINE_VERTEX_FLOATS } from './geometry';
import { buildHelperLines, createHelperPass, HELPER_PASS, helperVertexColors } from './helper-pass';
import { buildOverlayLines } from './overlay-pass';
import { LINES_SRGB_WGSL, LINES_WGSL } from './shaders';
import { HOST_QUEUES } from '../../host/host-graph';

const K = { fx: 500, fy: 500, cx: 320, cy: 240, referenceWidth: 640, referenceHeight: 480 };
const POSE = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.5, 1.2, 0, 1]);
// G403: the colours come from the shared palette module (editor-palette.test.ts checks the values)
const AXIS_X: readonly number[] = rgbaOf('x');
const AXIS_Z: readonly number[] = rgbaOf('z');
const FRUSTUM: readonly number[] = rgbaOf('capture');

function hasColor(lines: Float32Array, rgba: readonly number[]): boolean {
  const cols = helperVertexColors(lines);
  return cols.some((c) => c.every((v, i) => Math.abs(v - rgba[i]!) < 1e-6));
}

describe('editor-only helpers (V401)', () => {
  it('helper lines: grid + world axes always, the frustum with a capture', () => {
    const none = buildHelperLines({ gizmos: true, capture: false, pose: POSE, intrinsics: K });
    expect(none.vertexCount).toBeGreaterThan(0);
    expect(none.data.length).toBe(none.vertexCount * LINE_VERTEX_FLOATS);
    expect(hasColor(none.data, AXIS_X)).toBe(true);
    expect(hasColor(none.data, AXIS_Z)).toBe(true);
    expect(hasColor(none.data, FRUSTUM)).toBe(false);
    const withCap = buildHelperLines({ gizmos: true, capture: true, pose: POSE, intrinsics: K });
    expect(hasColor(withCap.data, FRUSTUM)).toBe(true);
    // no capture frame yet: no frustum even when the source is on
    const noPose = buildHelperLines({ gizmos: true, capture: true, pose: null, intrinsics: null });
    expect(hasColor(noPose.data, FRUSTUM)).toBe(false);
  });

  it('Gizmos off draws nothing', () => {
    const off = buildHelperLines({ gizmos: false, capture: true, pose: POSE, intrinsics: K });
    expect(off.vertexCount).toBe(0);
  });

  it('the in-scene overlay (game view too) has no axes and no frustum, only grid entities', () => {
    const none = buildOverlayLines(undefined);
    expect(none.length).toBe(0);
    const grid = buildOverlayLines([
      new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    ]);
    expect(grid.length).toBeGreaterThan(0);
    expect(hasColor(new Float32Array(grid), AXIS_X)).toBe(false);
    expect(hasColor(new Float32Array(grid), FRUSTUM)).toBe(false);
  });

  it('the helper pass is in queue hud (after encode), scene view only', () => {
    const p = createHelperPass({
      views: ['scene'],
      gizmos: () => true,
      capture: () => true,
      intrinsics: () => K,
    });
    expect(p.name).toBe(HELPER_PASS);
    expect(p.queue).toBe('hud');
    expect(p.views).toEqual(['scene']);
    expect(HOST_QUEUES.indexOf('hud')).toBeGreaterThan(HOST_QUEUES.indexOf('encode'));
    expect(p.reads).toContain('depth');
    expect(p.writes).toEqual(['encoded']);
  });

  it('the display-referred line shader does not linearise (the target is already sRGB)', () => {
    expect(LINES_WGSL).toContain('srgbToLinear');
    expect(LINES_SRGB_WGSL).not.toContain('srgbToLinear');
  });
});
