// SV02g: Scale tool math: layout (constant screen size, end-on axis hidden), hit-test (centre
// cube first, then the nearest axis shaft / tip), the drag (axis scale along the handle's screen
// direction, uniform from the centre, Cmd snap) and the minimum scale (never 0, never flipped).
import { describe, expect, it } from 'vitest';
import { perspectiveFov } from '../stage3/camera/conventions';
import { invert, lookAtCameraToWorld } from '../stage3/camera/mat4';
import { createViewCamera, WORLD_BASIS, type V2, type V3, type ViewCamera } from './gizmo-math';
import {
  beginScaleDrag,
  clampScale,
  dragScale,
  hitScale,
  SCALE,
  scaleGrabPoints,
  scaleLayout,
  type ScaleLayout,
} from './scale-math';

const W = 800;
const H = 450;
const vcOf = (eye: V3, target: V3 = [0, 0, 0]): ViewCamera =>
  createViewCamera(
    {
      view: Array.from(invert(lookAtCameraToWorld(eye, target))),
      proj: Array.from(perspectiveFov(40, W / H, 0.05, 100)),
      width: W,
      height: H,
    },
    W,
    H,
  )!;
const axis = (l: ScaleLayout, h: string) => l.axes.find((a) => a.handle === h)!;
const along = (l: ScaleLayout, h: string, px: number): V2 => {
  const a = axis(l, h);
  const len = Math.hypot(a.end.x - l.origin.x, a.end.y - l.origin.y);
  return {
    x: l.origin.x + ((a.end.x - l.origin.x) / len) * px,
    y: l.origin.y + ((a.end.y - l.origin.y) / len) * px,
  };
};

describe('scale gizmo layout / hit (SV02g)', () => {
  it('three axis handles of constant screen length near and far', () => {
    for (const eye of [
      [4, 3, 5],
      [40, 30, 50],
    ] as V3[]) {
      const l = scaleLayout(vcOf(eye), [0, 0, 0], WORLD_BASIS)!;
      expect(l.axes.map((a) => a.handle)).toEqual(['sx', 'sy', 'sz']);
      for (const a of l.axes) {
        expect(a.visible).toBe(true);
        const len = Math.hypot(a.end.x - l.origin.x, a.end.y - l.origin.y);
        expect(len).toBeGreaterThan(30);
        expect(len).toBeLessThanOrEqual(SCALE.axisPx + 1);
      }
    }
  });

  it('hit: the centre cube, each shaft and each tip; empty space = none', () => {
    const l = scaleLayout(vcOf([4, 3, 5]), [0, 0, 0], WORLD_BASIS)!;
    expect(hitScale(l, l.origin)).toBe('su');
    expect(hitScale(l, { x: l.origin.x + SCALE.centerHitPx - 1, y: l.origin.y })).toBe('su');
    const grab = scaleGrabPoints(l);
    for (const h of ['sx', 'sy', 'sz'] as const) {
      expect(hitScale(l, grab[h]!)).toBe(h);
      expect(hitScale(l, axis(l, h).end)).toBe(h);
    }
    expect(grab.su).toEqual(l.origin);
    expect(hitScale(l, { x: l.origin.x + 300, y: l.origin.y + 150 })).toBeNull();
  });

  it('the drawn cubes stay inside their hit reach (2D squares and the 3D cube silhouettes)', () => {
    expect(SCALE.cubePx * Math.SQRT2).toBeLessThanOrEqual(SCALE.tipHitPx);
    expect(SCALE.cubePx * Math.sqrt(3)).toBeLessThanOrEqual(SCALE.tipHitPx);
    expect(SCALE.centerPx * Math.SQRT2).toBeLessThanOrEqual(SCALE.centerHitPx);
    expect(SCALE.centerPx * Math.sqrt(3)).toBeLessThanOrEqual(SCALE.centerHitPx);
  });

  it('an axis seen end-on is hidden and not hit (nor grabbed)', () => {
    const l = scaleLayout(vcOf([0, 6, 0.001]), [0, 0, 0], WORLD_BASIS)!;
    expect(axis(l, 'sy').visible).toBe(false);
    expect(scaleGrabPoints(l).sy).toBeUndefined();
    expect(beginScaleDrag(l, 'sy', [1, 1, 1], l.origin)).toBeNull();
  });

  it('uses the basis it is given (the entity own axes)', () => {
    const c = Math.SQRT1_2;
    const basis: [V3, V3, V3] = [
      [c, 0, -c],
      [0, 1, 0],
      [c, 0, c],
    ];
    const l = scaleLayout(vcOf([4, 3, 5]), [0, 0, 0], basis)!;
    expect(axis(l, 'sx').dir).toEqual(basis[0]);
    expect(axis(l, 'sz').dir).toEqual(basis[2]);
  });
});

describe('scale gizmo drag (SV02g)', () => {
  const l = scaleLayout(vcOf([4, 3, 5]), [0, 0, 0], WORLD_BASIS)!;

  it('axis: travel along the handle screen direction / its screen length; only that axis', () => {
    const a = axis(l, 'sx');
    const len = Math.hypot(a.end.x - l.origin.x, a.end.y - l.origin.y);
    const p0 = along(l, 'sx', len * 0.75);
    const d = beginScaleDrag(l, 'sx', [2, 3, 4], p0)!;
    // outwards by one handle length: factor 2
    const out = dragScale(d, along(l, 'sx', len * 1.75), false);
    expect(out[0]).toBeCloseTo(4, 9);
    expect(out.slice(1)).toEqual([3, 4]);
    // travel across the handle direction does nothing
    const n = { x: -(a.end.y - l.origin.y) / len, y: (a.end.x - l.origin.x) / len };
    expect(dragScale(d, { x: p0.x + n.x * 40, y: p0.y + n.y * 40 }, false)[0]).toBeCloseTo(2, 9);
    // inwards by half: factor 0.5
    expect(dragScale(d, along(l, 'sx', len * 0.25), false)[0]).toBeCloseTo(1, 9);
  });

  it('uniform: right / up grows all three by the same factor, left / down shrinks', () => {
    const d = beginScaleDrag(l, 'su', [1, 2, -3], l.origin)!;
    const k = SCALE.axisPx * Math.SQRT1_2;
    const up = dragScale(d, { x: l.origin.x + k, y: l.origin.y - k }, false); // travel axisPx
    expect(up.map((v) => +v.toFixed(9))).toEqual([2, 4, -6]);
    const right = dragScale(
      d,
      { x: l.origin.x + SCALE.axisPx * Math.SQRT1_2, y: l.origin.y },
      false,
    );
    expect(right[0]).toBeCloseTo(1.5, 9);
    expect(right[1] / right[0]).toBeCloseTo(2, 9);
    const down = dragScale(d, { x: l.origin.x, y: l.origin.y + k / 2 }, false);
    expect(down[0]).toBeCloseTo(0.75, 9);
  });

  it('never reaches 0 nor flips: dragging past the origin stops at SCALE.min, sign kept', () => {
    const p0 = along(l, 'sy', 70);
    const d = beginScaleDrag(l, 'sy', [1, 0.5, 1], p0)!;
    const s = dragScale(d, along(l, 'sy', -500), false);
    expect(s[1]).toBe(SCALE.min);
    const neg = beginScaleDrag(l, 'su', [-2, 1, 1], l.origin)!;
    const t = dragScale(neg, { x: l.origin.x - 1000, y: l.origin.y + 1000 }, false);
    expect(t).toEqual([-SCALE.min, SCALE.min, SCALE.min]);
    expect(clampScale(0, 3)).toBe(SCALE.min);
    expect(clampScale(-1, 0)).toBe(-SCALE.min);
    expect(clampScale(2, 1.5)).toBe(3);
  });

  it('Cmd snaps the factor to SCALE.snap', () => {
    const d = beginScaleDrag(l, 'su', [1, 1, 1], l.origin)!;
    const s = dragScale(d, { x: l.origin.x + 13, y: l.origin.y - 13 }, true);
    const f = 1 + (13 * 2 * Math.SQRT1_2) / SCALE.axisPx;
    expect(s[0]).toBeCloseTo(Math.round(f / SCALE.snap) * SCALE.snap, 9);
  });
});
