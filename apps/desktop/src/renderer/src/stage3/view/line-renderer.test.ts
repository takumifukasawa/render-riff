// SV02b: the anti-aliased line renderer's CPU quad expansion (screen-space width in CSS px,
// near-plane clipping, depth-tested first, dash / thin-line parameters, arrow heads).
import { describe, expect, it } from 'vitest';
import {
  clipSegmentNear,
  expandLines,
  LINE_AA_PX,
  LINE_DEFAULT_WIDTH_PX,
  LINE_QUAD_FLOATS,
  LINE_QUAD_VERTICES,
  linePxPerCss,
  type LineSegment,
  type LineView,
} from './line-renderer';

// identity world -> clip: x, y in -1..1 map straight onto the target; z is the depth
const ID = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const VIEW: LineView = { viewProj: ID, width: 200, height: 100, pxPerCss: 2 };
const WHITE = [1, 1, 1, 1] as const;

const seg = (o: Partial<LineSegment> = {}): LineSegment => ({
  a: [-0.5, 0, 0.5],
  b: [0.5, 0, 0.5],
  color: WHITE,
  depthTest: true,
  ...o,
});

/** Vertex k of `data` as named fields. */
function vtx(data: Float32Array, k: number) {
  const o = k * LINE_QUAD_FLOATS;
  const f = (i: number) => data[o + i]!;
  return {
    clip: [f(0), f(1), f(2), f(3)],
    color: [f(4), f(5), f(6), f(7)],
    across: f(8),
    along: f(9),
    len: f(10),
    hw: f(11),
    dashOn: f(12),
    dashPeriod: f(13),
    alphaScale: f(14),
    // screen px (y down)
    sx: ((f(0) / f(3) + 1) / 2) * VIEW.width,
    sy: ((1 - f(1) / f(3)) / 2) * VIEW.height,
  };
}

describe('line renderer quad expansion (SV02b)', () => {
  it('a segment becomes one quad of width (CSS px x pxPerCss) + the AA margin', () => {
    const r = expandLines([seg({ widthPx: 1.5 })], VIEW);
    expect(r.tested).toBe(LINE_QUAD_VERTICES);
    expect(r.always).toBe(0);
    const vs = Array.from({ length: 6 }, (_, k) => vtx(r.data, k));
    const hw = (1.5 * 2) / 2; // 1.5 CSS px at 2 px per CSS px
    const he = hw + LINE_AA_PX;
    // the segment runs x 50..150 at y 50 on screen; the quad spans y 50 +- he
    const ys = vs.map((v) => v.sy);
    expect(Math.min(...ys)).toBeCloseTo(50 - he, 5);
    expect(Math.max(...ys)).toBeCloseTo(50 + he, 5);
    // and is extended past each end by the cap (hw + AA)
    const xs = vs.map((v) => v.sx);
    expect(Math.min(...xs)).toBeCloseTo(50 - he, 5);
    expect(Math.max(...xs)).toBeCloseTo(150 + he, 5);
    for (const v of vs) {
      expect(v.hw).toBeCloseTo(hw, 6);
      expect(Math.abs(v.across)).toBeCloseTo(he, 6);
      expect(v.len).toBeCloseTo(100, 5);
      expect(v.clip[2]).toBeCloseTo(0.5, 6); // depth kept for the depth test
      expect(v.color).toEqual([1, 1, 1, 1]);
      expect(v.dashPeriod).toBe(0);
      expect(v.alphaScale).toBe(1);
    }
    expect(vs.map((v) => v.along).sort((p, q) => p - q)[0]).toBeCloseTo(-he, 5);
    expect(Math.max(...vs.map((v) => v.along))).toBeCloseTo(100 + he, 5);
  });

  it('the width is constant on screen whatever the depth (perspective)', () => {
    // a perspective-like matrix: w = z (column-major, row 3 = [0 0 1 0])
    const P = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0.5, 1, 0, 0, 0, 0];
    const v: LineView = { viewProj: P, width: 200, height: 200, pxPerCss: 1 };
    for (const z of [1, 4, 20]) {
      const r = expandLines([seg({ a: [-0.2 * z, 0, z], b: [0.2 * z, 0, z], widthPx: 2 })], v);
      const ys = Array.from({ length: 6 }, (_, k) => {
        const o = k * LINE_QUAD_FLOATS;
        return ((1 - r.data[o + 1]! / r.data[o + 3]!) / 2) * 200;
      });
      expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(2 * (1 + LINE_AA_PX), 4);
    }
  });

  it('the default width is about 1.5 CSS px', () => {
    expect(LINE_DEFAULT_WIDTH_PX).toBeGreaterThanOrEqual(1.25);
    expect(LINE_DEFAULT_WIDTH_PX).toBeLessThanOrEqual(2);
    const r = expandLines([seg()], { ...VIEW, pxPerCss: 1 });
    expect(vtx(r.data, 0).hw).toBeCloseTo(LINE_DEFAULT_WIDTH_PX / 2, 6);
  });

  it('a line thinner than one render pixel is drawn 1 px wide with reduced opacity', () => {
    const r = expandLines([seg({ widthPx: 1 })], { ...VIEW, pxPerCss: 0.5 });
    const v = vtx(r.data, 0);
    expect(v.hw).toBeCloseTo(0.5, 6);
    expect(v.alphaScale).toBeCloseTo(0.5, 6);
  });

  it('dash lengths are CSS px scaled to render px; alpha is carried', () => {
    const r = expandLines([seg({ dash: { on: 5, off: 4 }, color: [1, 0.5, 0, 0.6] })], VIEW);
    const v = vtx(r.data, 0);
    expect(v.dashOn).toBeCloseTo(10, 6);
    expect(v.dashPeriod).toBeCloseTo(18, 6);
    expect(v.color[3]).toBeCloseTo(0.6, 6);
  });

  it('depth-tested segments come first, then the always-on-top ones', () => {
    const r = expandLines(
      [
        seg({ depthTest: false, color: [1, 0, 0, 1] }),
        seg({ depthTest: true, color: [0, 1, 0, 1] }),
        seg({ depthTest: false, color: [0, 0, 1, 1] }),
      ],
      VIEW,
    );
    expect(r.tested).toBe(6);
    expect(r.always).toBe(12);
    expect(vtx(r.data, 0).color).toEqual([0, 1, 0, 1]);
    expect(vtx(r.data, 6).color).toEqual([1, 0, 0, 1]);
    expect(vtx(r.data, 12).color).toEqual([0, 0, 1, 1]);
  });

  it('a segment wholly behind the near plane is dropped; one crossing it is clipped', () => {
    expect(expandLines([seg({ a: [0, 0, -1], b: [0.5, 0, -0.2] })], VIEW).tested).toBe(0);
    const r = expandLines([seg({ a: [0, 0, -1], b: [0.5, 0, 1] })], VIEW);
    expect(r.tested).toBe(6);
    // the clipped end sits on the near plane (z = 0), the other keeps its depth
    const zs = Array.from({ length: 6 }, (_, k) => vtx(r.data, k).clip[2]!);
    expect(Math.min(...zs)).toBeCloseTo(0, 6);
    expect(Math.max(...zs)).toBeCloseTo(1, 6);
    expect(clipSegmentNear([0, 0, -1, 1], [0, 0, -0.5, 1])).toBeNull();
    const c = clipSegmentNear([0, 0, -1, 1], [2, 0, 1, 1])!;
    expect(c[0]).toEqual([1, 0, 0, 1]);
  });

  it('an arrow gets two head wings at b (3 quads), solid even on a dashed line', () => {
    const r = expandLines([seg({ arrow: true, dash: { on: 5, off: 4 } })], VIEW);
    expect(r.tested).toBe(18);
    expect(vtx(r.data, 6).dashPeriod).toBe(0);
    expect(vtx(r.data, 12).dashPeriod).toBe(0);
  });

  it('reuses the given array when it is large enough, grows it otherwise', () => {
    const big = new Float32Array(4096);
    expect(expandLines([seg()], VIEW, big).data).toBe(big);
    const small = new Float32Array(8);
    const r = expandLines([seg(), seg()], VIEW, small);
    expect(r.data.length).toBeGreaterThanOrEqual(12 * LINE_QUAD_FLOATS);
  });

  it('nothing for an empty target', () => {
    expect(expandLines([seg()], { ...VIEW, width: 0 }).tested).toBe(0);
  });

  it('render px per CSS px: the editor viewport, else the tab size x dpr, else scale x dpr', () => {
    expect(linePxPerCss({ renderWidth: 960, viewportCssWidth: 640, scale: 0.5, dpr: 2 })).toBe(1.5);
    expect(linePxPerCss({ renderWidth: 640, tabPxWidth: 1280, scale: 0.5, dpr: 2 })).toBe(1);
    expect(linePxPerCss({ renderWidth: 640, scale: 0.5, dpr: 2 })).toBe(1);
    expect(linePxPerCss({ renderWidth: 640, scale: 0, dpr: 0 })).toBe(1);
  });
});
