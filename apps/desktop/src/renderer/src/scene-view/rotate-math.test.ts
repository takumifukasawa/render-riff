// G401: rotate gizmo math: ring layout (front half only, constant screen radius), ring hit-test,
// the drag angle (plane mode follows the pointer round, unwrapped past 180 deg; tangent mode for a
// ring seen edge-on), Cmd snap to 15 deg, quaternion helpers and the local rotation under a parent.
import { describe, expect, it } from 'vitest';
import { composeTRS } from '@render-riff/scene';
import { perspectiveFov } from '../stage3/camera/conventions';
import { invert, lookAtCameraToWorld } from '../stage3/camera/mat4';
import {
  add,
  createViewCamera,
  mul4,
  projectPoint,
  scale,
  screenRay,
  WORLD_BASIS,
  xformPoint,
  type V2,
  type V3,
  type ViewCamera,
} from './gizmo-math';
import {
  beginRotateDrag,
  dragRotate,
  hitRing,
  quatAxisAngle,
  quatFromMatrix,
  quatMul,
  ringGrabPoint,
  rotateLayout,
  rotateLocal,
  ROTATE,
  type RotateLayout,
} from './rotate-math';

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
const ring = (g: RotateLayout, h: string) => g.rings.find((r) => r.handle === h)!;
const q4 = (q: readonly number[]) => q.map((v) => +v.toFixed(6) + 0);

describe('rotate gizmo layout / hit (G401)', () => {
  const vc = vcOf([4, 3, 5]);
  const g = rotateLayout(vc, [0, 0, 0], WORLD_BASIS)!;

  it('three axis rings + the view ring at constant screen radius; front half only', () => {
    expect(g.rings.map((r) => r.handle)).toEqual(['rx', 'ry', 'rz', 'rv']);
    for (const h of ['rx', 'ry', 'rz']) {
      const r = ring(g, h);
      const n = r.front.filter(Boolean).length;
      expect(n).toBeGreaterThan(ROTATE.segments * 0.4);
      expect(n).toBeLessThan(ROTATE.segments * 0.6);
    }
    const v = ring(g, 'rv');
    expect(v.front.every(Boolean)).toBe(true);
    // the view ring is a screen circle of viewRadiusPx (perspective: within a few px)
    for (const p of v.points)
      expect(
        Math.abs(Math.hypot(p.x - g.origin.x, p.y - g.origin.y) - ROTATE.viewRadiusPx),
      ).toBeLessThan(4);
  });

  it('hit: each ring at its grab point; empty space and the back half = none', () => {
    for (const h of ['rx', 'ry', 'rz', 'rv'] as const) {
      const p = ringGrabPoint(ring(g, h))!;
      expect(hitRing(g, p)).toBe(h);
    }
    expect(hitRing(g, g.origin)).toBeNull();
    expect(hitRing(g, { x: 5, y: 5 })).toBeNull();
  });
});

describe('rotate drag angle (G401)', () => {
  it('plane mode: dragging along a face-on ring gives the swept angle, unwrapped past 180', () => {
    // looking down +Y at the origin: the Y ring is face-on
    const vc = vcOf([0.001, 6, 0]);
    const g = rotateLayout(vc, [0, 0, 0], WORLD_BASIS)!;
    const ry = ring(g, 'ry');
    const R = g.worldRadius;
    const at = (a: number): V2 => {
      const p = projectPoint(vc, [R * Math.sin(a), 0, R * Math.cos(a)])!;
      return { x: p.x, y: p.y };
    };
    const rayAt = (p: V2) => screenRay(vc, p.x, p.y)!;
    const p0 = at(0);
    const d = beginRotateDrag(vc, ry, [0, 0, 0], rayAt(p0), p0)!;
    expect(d.mode).toBe('plane');
    let angle = 0;
    // a point at angle a about +Y from +Z: (sin a, 0, cos a)
    for (let a = 0.2; a <= 4.01; a += 0.2) angle = dragRotate(d, rayAt(at(a)), at(a), false)!;
    expect(angle).toBeCloseTo(4, 4); // > PI: unwrapped
    // snap: 4 rad = 229.2 deg -> 225 deg
    expect(dragRotate(d, rayAt(at(4)), at(4), true)).toBeCloseTo((225 * Math.PI) / 180, 6);
  });

  it('tangent mode for an edge-on ring: travel along the screen tangent / radius', () => {
    // looking along -Z: the Y ring is edge-on (a horizontal line on screen)
    const vc = vcOf([0, 0, 6]);
    const g = rotateLayout(vc, [0, 0, 0], WORLD_BASIS)!;
    const ry = ring(g, 'ry');
    const p0 = ringGrabPoint(ry)!;
    const d = beginRotateDrag(vc, ry, [0, 0, 0], screenRay(vc, p0.x, p0.y)!, p0)!;
    expect(d.mode).toBe('tangent');
    const to = { x: p0.x + d.tangent.x * ROTATE.radiusPx, y: p0.y + d.tangent.y * ROTATE.radiusPx };
    expect(dragRotate(d, screenRay(vc, to.x, to.y)!, to, false)).toBeCloseTo(1, 6);
    // the front of a Y ring seen from +Z is its +Z side; increasing angle about +Y moves it to +X
    expect(d.tangent.x).toBeGreaterThan(0.99);
  });
});

describe('quaternions (G401)', () => {
  it('from matrix (scale removed) round trips composeTRS', () => {
    const q = quatAxisAngle([0.3, 1, -0.2], 1.1);
    const m = composeTRS([1, 2, 3], q, [2, 0.5, 3]);
    expect(q4(quatFromMatrix(m))).toEqual(q4(q[3] < 0 ? q.map((v) => -v) : q));
    // 180 deg about x (trace < 0 branch)
    expect(q4(quatFromMatrix(composeTRS([0, 0, 0], [1, 0, 0, 0], [1, 1, 1])))).toEqual([
      1, 0, 0, 0,
    ]);
  });

  it('rotateLocal: a root = delta x r; a child keeps its world rotation = delta x world', () => {
    const r = quatAxisAngle([0, 1, 0], 0.4);
    const delta = quatAxisAngle([1, 0, 0], 0.7);
    expect(q4(rotateLocal(null, r, delta))).toEqual(q4(quatMul(delta, r)));
    const parentQ = quatAxisAngle([0, 0, 1], 1.2);
    const parent = composeTRS([3, 0, 0], parentQ, [2, 2, 2]);
    const local = rotateLocal(parent, r, delta);
    // world rotation of the child after = parentQ * local = delta * parentQ * r
    expect(q4(quatMul(parentQ, local))).toEqual(q4(quatMul(delta, quatMul(parentQ, r))));
  });

  it.each([[[-1, 1, 1]], [[1, -1, 1]], [[1, 1, -1]], [[-1, -1, -1]]] as [V3][])(
    'SC1: rotateLocal under a parent mirrored by scale %j turns as the ring',
    (s) => {
      const parent = composeTRS([1, 0, 0], quatAxisAngle([0.2, 1, 0.4], 0.6), s);
      const start = quatAxisAngle([1, 0.5, 0], 0.7);
      const delta = quatAxisAngle([0, 0, 1], Math.PI / 6);
      const worldAxes = (r: readonly number[]) => {
        const m = mul4(
          parent,
          composeTRS([0, 0, 0], r as [number, number, number, number], [1, 1, 1]),
        );
        return [0, 1, 2].map((c): V3 => [m[c * 4]!, m[c * 4 + 1]!, m[c * 4 + 2]!]);
      };
      const turn = composeTRS([0, 0, 0], delta, [1, 1, 1]);
      const got = worldAxes(rotateLocal(parent, start, delta));
      worldAxes(start).forEach((axis, i) => {
        const want = xformPoint(turn, axis);
        for (let k = 0; k < 3; k++) expect(got[i]![k]).toBeCloseTo(want[k]!, 5);
      });
    },
  );

  it('axis-angle rotates a vector the right-handed way', () => {
    const q = quatAxisAngle([0, 1, 0], Math.PI / 2);
    const m = composeTRS([0, 0, 0], q, [1, 1, 1]);
    // +Z about +Y by 90 deg -> +X
    expect([m[8], m[9], m[10]].map((v) => +v!.toFixed(6) + 0)).toEqual([1, 0, 0]);
    expect(add([1, 0, 0], scale([0, 1, 0], 2))).toEqual([1, 2, 0]);
  });
});
