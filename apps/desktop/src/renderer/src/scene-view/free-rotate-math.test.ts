// SV02i: free (trackball) rotate: the sphere outline (drawn = hit), ring priority, the arcball
// drag (the grabbed point follows the pointer, rim drag rolls about the view direction).
import { describe, expect, it } from 'vitest';
import { perspectiveFov } from '../stage3/camera/conventions';
import { invert, lookAtCameraToWorld } from '../stage3/camera/mat4';
import {
  createViewCamera,
  dot,
  normalize,
  projectPoint,
  screenRay,
  sub,
  WORLD_BASIS,
  type V3,
  type ViewCamera,
} from './gizmo-math';
import {
  beginFreeRotate,
  dragFreeRotate,
  freeGrabPoint,
  hitFree,
  hitRotate,
  withFreeSphere,
} from './free-rotate-math';
import { ringGrabPoint, rotateLayout, ROTATE, type Quat } from './rotate-math';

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
const rot = (q: Quat, v: V3): V3 => {
  const [x, y, z, w] = q;
  const t: V3 = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])];
  return [
    v[0] + w * t[0] + (y * t[2] - z * t[1]),
    v[1] + w * t[1] + (z * t[0] - x * t[2]),
    v[2] + w * t[2] + (x * t[1] - y * t[0]),
  ];
};
const layoutAt = (eye: V3, c: V3 = [0, 0, 0]) => {
  const vc = vcOf(eye, c);
  return { vc, g: withFreeSphere(vc, rotateLayout(vc, c, WORLD_BASIS)!, c) };
};

describe('free rotate sphere (SV02i)', () => {
  it('the outline is about the ring radius round the centre, near and far', () => {
    for (const eye of [
      [4, 3, 5],
      [40, 30, 50],
    ] as V3[]) {
      const { g } = layoutAt(eye);
      const s = g.sphere!;
      for (const p of s.outline) {
        const r = Math.hypot(p.x - s.origin.x, p.y - s.origin.y);
        expect(r).toBeGreaterThan(ROTATE.radiusPx * 0.95);
        expect(r).toBeLessThan(ROTATE.radiusPx * 1.1);
      }
    }
  });

  it('drawn outline = hit: just inside hits, just outside does not; world points project onto it', () => {
    const { vc, g } = layoutAt([3, 2, 4], [0.5, 0, 0]);
    const s = g.sphere!;
    s.outline.forEach((p, k) => {
      const dx = p.x - s.origin.x;
      const dy = p.y - s.origin.y;
      const l = Math.hypot(dx, dy);
      expect(hitFree(s, { x: p.x - (dx / l) * 2, y: p.y - (dy / l) * 2 })).toBe(true);
      expect(hitFree(s, { x: p.x + (dx / l) * 2, y: p.y + (dy / l) * 2 })).toBe(false);
      const q = projectPoint(vc, s.world[k]!)!;
      expect(Math.hypot(q.x - p.x, q.y - p.y)).toBeLessThan(0.5);
    });
  });

  it('rings keep priority; inside them the sphere; outside nothing', () => {
    const { g } = layoutAt([4, 3, 5]);
    for (const r of g.rings) expect(hitRotate(g, ringGrabPoint(r)!)).toBe(r.handle);
    const p = freeGrabPoint(g)!;
    expect(p).not.toBeNull();
    expect(hitRotate(g, p)).toBe('rf');
    expect(hitRotate(g, { x: g.origin.x + 3, y: g.origin.y + 2 })).toBe('rf');
    expect(hitRotate(g, { x: g.origin.x + 200, y: g.origin.y })).toBeNull();
    expect(hitRotate({ ...g, sphere: null }, p)).toBeNull();
  });
});

describe('free rotate drag (SV02i)', () => {
  const c: V3 = [0.2, 0.1, -0.3];
  const { vc, g } = layoutAt([4, 3, 5], c);
  const R = g.worldRadius;
  const hitPoint = (x: number, y: number): V3 => {
    const r = screenRay(vc, x, y)!;
    const t = dot(sub(c, r.o), r.d);
    const cl: V3 = [r.o[0] + r.d[0] * t, r.o[1] + r.d[1] * t, r.o[2] + r.d[2] * t];
    const off = sub(cl, c);
    const h = Math.sqrt(R * R - dot(off, off));
    return [cl[0] - r.d[0] * h, cl[1] - r.d[1] * h, cl[2] - r.d[2] * h];
  };

  it('no move = identity; the grabbed surface point stays under the pointer', () => {
    const p0 = { x: g.origin.x - 20, y: g.origin.y + 10 };
    const d = beginFreeRotate(c, R, screenRay(vc, p0.x, p0.y)!)!;
    const q0 = dragFreeRotate(d, screenRay(vc, p0.x, p0.y)!)!;
    expect(Math.abs(q0[3])).toBeCloseTo(1, 9);
    const start = sub(hitPoint(p0.x, p0.y), c);
    let q: Quat = q0;
    for (let i = 1; i <= 10; i++)
      q = dragFreeRotate(d, screenRay(vc, p0.x + i * 4, p0.y - i * 3)!)!;
    const now = rot(q, start);
    const want = sub(hitPoint(p0.x + 40, p0.y - 30), c);
    for (let i = 0; i < 3; i++) expect(now[i]!).toBeCloseTo(want[i]!, 6);
  });

  it('a drag round the rim rolls about the view direction', () => {
    const d = beginFreeRotate(c, R, screenRay(vc, g.origin.x + 150, g.origin.y)!)!;
    const q = dragFreeRotate(d, screenRay(vc, g.origin.x, g.origin.y - 150)!)!;
    const axis = normalize([q[0], q[1], q[2]])!;
    const view = screenRay(vc, g.origin.x, g.origin.y)!.d;
    // perspective: each off-centre ray sees the rim plane a little tilted
    expect(Math.abs(dot(axis, view))).toBeGreaterThan(0.9);
    expect(2 * Math.acos(Math.min(1, Math.abs(q[3])))).toBeGreaterThan(1.3);
  });
});
