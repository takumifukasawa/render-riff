import { describe, expect, it } from 'vitest';
import { composeTRS } from '@render-riff/scene';
import { perspectiveFov } from '../stage3/camera/conventions';
import { invert, lookAtCameraToWorld, multiply } from '../stage3/camera/mat4';
import type { SceneFrameCamera } from '../host/scene-tab-stream';
import {
  GIZMO,
  WORLD_BASIS,
  beginGizmoDrag,
  boxCorners,
  closestOnAxis,
  createViewCamera,
  dragGizmo,
  gizmoBasis,
  gizmoLayout,
  hitGizmo,
  inv4,
  localPosition,
  mul4,
  pickEntity,
  projectPoint,
  rayBoxT,
  raySphereT,
  rayPlane,
  screenRay,
  worldPerPixel,
  xformPoint,
  type V3,
  type ViewCamera,
} from './gizmo-math';

const W = 800;
const H = 450;

/** A frame camera as the output sends it: eye looking at target, 40 deg fov, WebGPU depth. */
function frameCam(eye: V3, target: V3 = [0, 0, 0], w = W, h = H): SceneFrameCamera {
  const view = invert(lookAtCameraToWorld(eye, target));
  const proj = perspectiveFov(40, w / h, 0.05, 100);
  return { view: Array.from(view), proj: Array.from(proj), width: w, height: h };
}
const vcOf = (eye: V3, target: V3 = [0, 0, 0], w = W, h = H): ViewCamera =>
  createViewCamera(frameCam(eye, target, w, h), w, h)!;

const close3 = (a: readonly number[] | null, b: readonly number[], d = 6) => {
  expect(a).not.toBeNull();
  for (let i = 0; i < 3; i++) expect(a![i]).toBeCloseTo(b[i]!, d);
};

describe('gizmo math: camera (SC04)', () => {
  it('inverse: m * inv(m) = I; singular -> null', () => {
    const m = composeTRS([1, -2, 3], [0.2, 0.3, -0.1, 0.92], [2, 0.5, 1.5]);
    const p = mul4(m, inv4(m)!);
    for (let i = 0; i < 16; i++) expect(p[i]).toBeCloseTo(i % 5 === 0 ? 1 : 0, 9);
    expect(inv4(new Float64Array(16))).toBeNull();
    // matches the stage-3 camera math
    const ref = invert(Float64Array.from(m));
    const mine = inv4(m)!;
    for (let i = 0; i < 16; i++) expect(mine[i]).toBeCloseTo(ref[i]!, 9);
  });

  it('the target projects to the picture centre; a ray through a projected point hits it', () => {
    const vc = vcOf([3, 2, 5]);
    const c = projectPoint(vc, [0, 0, 0])!;
    expect(c.x).toBeCloseTo(W / 2, 6);
    expect(c.y).toBeCloseTo(H / 2, 6);
    const p: V3 = [0.7, 0.4, -0.3];
    const s = projectPoint(vc, p)!;
    const r = screenRay(vc, s.x, s.y)!;
    // p lies on the ray
    const t = (p[0] - r.o[0]) / r.d[0];
    close3([r.o[0] + t * r.d[0], r.o[1] + t * r.d[1], r.o[2] + t * r.d[2]], p, 6);
    // screen y grows downwards: a point above the target is above the centre
    expect(projectPoint(vc, [0, 1, 0])!.y).toBeLessThan(c.y);
    // behind the camera: null
    expect(projectPoint(vc, [6, 4, 10])).toBeNull();
  });

  it('world per pixel: an axis of GIZMO.axisPx world-per-pixel units is axisPx long on screen', () => {
    for (const eye of [
      [0, 0, 3],
      [0, 0, 30],
      [4, 3, 1],
    ] as V3[]) {
      const vc = vcOf(eye);
      const L = GIZMO.axisPx * worldPerPixel(vc, [0, 0, 0])!;
      // perpendicular to the view direction at the target: exactly axisPx
      const right = normalizeV(crossV(sub3([0, 0, 0], eye), [0, 1, 0]));
      const a = projectPoint(vc, [0, 0, 0])!;
      const b = projectPoint(vc, [right[0] * L, right[1] * L, right[2] * L])!;
      expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeCloseTo(GIZMO.axisPx, 1);
    }
  });
});

describe('gizmo math: layout + hit-test', () => {
  const vc = vcOf([4, 3, 5]);
  const g = gizmoLayout(vc, [0, 0, 0], WORLD_BASIS)!;

  it('constant screen size: the same layout size near and far', () => {
    const far = gizmoLayout(vcOf([40, 30, 50]), [0, 0, 0], WORLD_BASIS)!;
    const len = (l: typeof g, i: number) =>
      Math.hypot(l.axes[i]!.end.x - l.origin.x, l.axes[i]!.end.y - l.origin.y);
    for (let i = 0; i < 3; i++) expect(len(far, i)).toBeCloseTo(len(g, i), 0);
    expect(far.worldLength).toBeGreaterThan(g.worldLength * 9);
  });

  it('hits each axis near its tip, each plane inside its square, nothing far away', () => {
    for (const ax of g.axes) {
      expect(ax.visible).toBe(true);
      const at = {
        x: g.origin.x + (ax.end.x - g.origin.x) * 0.85 + 3,
        y: g.origin.y + (ax.end.y - g.origin.y) * 0.85,
      };
      expect(hitGizmo(g, at)).toBe(ax.handle);
    }
    for (const pl of g.planes) {
      expect(pl.visible).toBe(true);
      const c = {
        x: pl.quad.reduce((s, p) => s + p.x, 0) / 4,
        y: pl.quad.reduce((s, p) => s + p.y, 0) / 4,
      };
      expect(hitGizmo(g, c)).toBe(pl.handle);
    }
    expect(hitGizmo(g, { x: g.origin.x + 300, y: g.origin.y + 200 })).toBeNull();
    expect(hitGizmo(g, { x: g.origin.x + 200, y: g.origin.y })).toBeNull();
  });

  it('an axis seen end-on is hidden and not hit; its two edge-on planes too', () => {
    const top = gizmoLayout(vcOf([0, 6, 0.001]), [0, 0, 0], WORLD_BASIS)!;
    const y = top.axes.find((a) => a.handle === 'y')!;
    expect(y.visible).toBe(false);
    expect(hitGizmo(top, top.origin)).not.toBe('y');
    expect(top.planes.find((p) => p.handle === 'xy')!.visible).toBe(false);
    expect(top.planes.find((p) => p.handle === 'yz')!.visible).toBe(false);
    expect(top.planes.find((p) => p.handle === 'xz')!.visible).toBe(true);
  });

  it('SV02d: the world corners of each plane square project to its screen quad; toEye faces the eye', () => {
    for (const pl of g.planes) {
      pl.world.forEach((w, k) => {
        const s = projectPoint(vc, w)!;
        expect(s.x).toBeCloseTo(pl.quad[k]!.x, 6);
        expect(s.y).toBeCloseTo(pl.quad[k]!.y, 6);
      });
    }
    const eye: V3 = [4, 3, 5];
    const n = Math.hypot(...eye);
    close3(g.toEye, [eye[0] / n, eye[1] / n, eye[2] / n], 6);
  });

  it('behind the camera: no gizmo', () => {
    expect(gizmoLayout(vc, [8, 6, 10], WORLD_BASIS)).toBeNull();
  });

  it('local basis = the entity rotation (normalised, scale ignored); world = identity', () => {
    const q = Math.SQRT1_2;
    const m = composeTRS([1, 2, 3], [0, q, 0, q], [3, 3, 3]); // 90 deg about +Y
    const b = gizmoBasis(m, 'local');
    close3(b[0], [0, 0, -1]);
    close3(b[2], [1, 0, 0]);
    expect(gizmoBasis(m, 'world')).toBe(WORLD_BASIS);
  });
});

describe('gizmo math: drag', () => {
  it('axis: closest point of the ray on the axis line', () => {
    // a ray along -z through (2, 5, 10): closest point on the x axis at s = 2
    expect(closestOnAxis([0, 0, 0], [1, 0, 0], { o: [2, 5, 10], d: [0, 0, -1] })).toBeCloseTo(2);
    // parallel: null
    expect(closestOnAxis([0, 0, 0], [0, 0, 1], { o: [2, 5, 10], d: [0, 0, -1] })).toBeNull();
    // behind the ray origin: null
    expect(closestOnAxis([0, 0, 0], [1, 0, 0], { o: [2, 5, 10], d: [0, 0, 1] })).toBeNull();
  });

  it('plane: ray / plane intersection; parallel or behind -> null', () => {
    close3(rayPlane({ o: [1, 5, 2], d: [0, -1, 0] }, [0, 0, 0], [0, 1, 0]), [1, 0, 2]);
    expect(rayPlane({ o: [1, 5, 2], d: [1, 0, 0] }, [0, 0, 0], [0, 1, 0])).toBeNull();
    expect(rayPlane({ o: [1, 5, 2], d: [0, 1, 0] }, [0, 0, 0], [0, 1, 0])).toBeNull();
  });

  it('X axis drag follows the pointer along x only (y / z unchanged); grab offset kept', () => {
    const vc = vcOf([4, 3, 5]);
    const start: V3 = [0.5, 0.25, -0.2];
    const g = gizmoLayout(vc, start, WORLD_BASIS)!;
    // grab the arrow at 60 % of its world length
    const grab = projectPoint(vc, [start[0] + 0.6 * g.worldLength, start[1], start[2]])!;
    expect(hitGizmo(g, grab)).toBe('x');
    const d = beginGizmoDrag('x', start, WORLD_BASIS, screenRay(vc, grab.x, grab.y)!)!;
    expect(d).not.toBeNull();
    // no move: the same position
    close3(dragGizmo(d, screenRay(vc, grab.x, grab.y)!), start);
    // the pointer where the point 1.0 further along x projects
    const target = projectPoint(vc, [start[0] + 0.6 * g.worldLength + 1, start[1], start[2]])!;
    const p = dragGizmo(d, screenRay(vc, target.x, target.y)!)!;
    close3(p, [start[0] + 1, start[1], start[2]], 5);
  });

  it('plane drag (XZ) moves on the plane: y unchanged; any pointer offset in the plane follows', () => {
    const vc = vcOf([4, 3, 5]);
    const start: V3 = [0.3, 1, 0.1];
    const at = projectPoint(vc, [0.5, 1, 0.3])!; // a point on the y = 1 plane
    const d = beginGizmoDrag('xz', start, WORLD_BASIS, screenRay(vc, at.x, at.y)!)!;
    const to = projectPoint(vc, [1.5, 1, -0.7])!;
    close3(dragGizmo(d, screenRay(vc, to.x, to.y)!), [1.3, 1, -0.9], 5);
  });

  it('G403: the screen-plane circle: hit at the origin, the drag moves in the plane facing the camera', () => {
    const vc = vcOf([4, 3, 5]);
    const g = gizmoLayout(vc, [0.3, 1, 0.1], WORLD_BASIS)!;
    expect(hitGizmo(g, g.origin)).toBe('screen');
    expect(hitGizmo(g, { x: g.origin.x + GIZMO.screenPx - 1, y: g.origin.y })).toBe('screen');
    expect(hitGizmo(g, { x: g.origin.x + GIZMO.screenPx + 6, y: g.origin.y })).not.toBe('screen');
    const start: V3 = [0.3, 1, 0.1];
    const at = projectPoint(vc, start)!;
    const ray0 = screenRay(vc, at.x, at.y)!;
    const d = beginGizmoDrag('screen', start, WORLD_BASIS, ray0)!;
    expect(d).not.toBeNull();
    const to = projectPoint(vc, [1.3, 2, -0.4])!;
    const p = dragGizmo(d, screenRay(vc, to.x, to.y)!)!;
    // the move lies in the plane through the start whose normal is the press ray: the distance to
    // that plane did not change, all three coordinates moved
    const delta: V3 = [p[0] - start[0], p[1] - start[1], p[2] - start[2]];
    expect(
      Math.abs(delta[0] * ray0.d[0] + delta[1] * ray0.d[1] + delta[2] * ray0.d[2]),
    ).toBeLessThan(1e-9);
    expect(delta.every((v) => Math.abs(v) > 1e-3)).toBe(true);
    // Cmd snap in world axes: every coordinate on the step grid
    const snapped = dragGizmo(d, screenRay(vc, to.x, to.y)!, { step: 0.25, space: 'world' })!;
    for (const v of snapped) expect(v / 0.25).toBeCloseTo(Math.round(v / 0.25), 9);
  });

  it('local axes: moving along the entity x axis', () => {
    const q = Math.SQRT1_2;
    const m = composeTRS([0, 0, 0], [0, q, 0, q], [1, 1, 1]);
    const basis = gizmoBasis(m, 'local'); // local x = world -z
    const ray = { o: [0, 5, 0] as V3, d: [0, -1, 0] as V3 };
    const d = beginGizmoDrag('x', [0, 0, 0], basis, ray)!;
    const p = dragGizmo(d, { o: [3, 5, -2], d: [0, -1, 0] })!;
    close3(p, [0, 0, -2]);
  });

  it('snapping: world axes land on the grid; local axes move in increments', () => {
    const start: V3 = [0.1, 0.33, 0];
    const ray0 = { o: [0.1, 5, 0] as V3, d: [0, -1, 0] as V3 };
    const d = beginGizmoDrag('x', start, WORLD_BASIS, ray0)!;
    const ray = { o: [0.1 + 0.37, 5, 0] as V3, d: [0, -1, 0] as V3 }; // +0.37 along x
    close3(dragGizmo(d, ray), [0.47, 0.33, 0]);
    close3(dragGizmo(d, ray, { step: 0.25, space: 'world' }), [0.5, 0.33, 0]);
    close3(dragGizmo(d, ray, { step: 0.25, space: 'local' }), [0.35, 0.33, 0]);
    // plane: both moved coordinates snap, the third stays
    const dp = beginGizmoDrag('xz', start, WORLD_BASIS, { o: [0.1, 5, 0], d: [0, -1, 0] })!;
    close3(
      dragGizmo(dp, { o: [0.9, 5, 0.6], d: [0, -1, 0] }, { step: 0.25, space: 'world' }),
      [1, 0.33, 0.5],
    );
  });

  it('edge-on plane / parallel axis: the drag does not start', () => {
    expect(beginGizmoDrag('xz', [0, 0, 0], WORLD_BASIS, { o: [0, 0, 5], d: [1, 0, 0] })).toBeNull();
    expect(beginGizmoDrag('z', [0, 0, 0], WORLD_BASIS, { o: [0, 0, 5], d: [0, 0, -1] })).toBeNull();
  });
});

describe('gizmo math: parent space + picking', () => {
  it('a world position under a moved / rotated / scaled parent -> local translation', () => {
    const q = Math.SQRT1_2;
    const parent = composeTRS([1, 2, 3], [0, q, 0, q], [2, 2, 2]);
    const local: V3 = [0.5, -0.25, 1];
    const world = xformPoint(parent, local);
    close3(localPosition(parent, world), local);
    close3(localPosition(null, [4, 5, 6]), [4, 5, 6]);
    expect(localPosition(new Float32Array(16), [1, 1, 1])).toBeNull();
    // and back: the child's world matrix puts it where the gizmo dragged it
    const child = composeTRS(localPosition(parent, [7, 8, 9])!, [0, 0, 0, 1], [1, 1, 1]);
    const m = multiply(Float64Array.from(parent), Float64Array.from(child));
    close3([m[12]!, m[13]!, m[14]!], [7, 8, 9], 5);
  });

  it('ray vs unit cube x world: entry distance, misses, inside = 0', () => {
    const m = composeTRS([0, 0, -5], [0, 0, 0, 1], [2, 2, 2]);
    expect(rayBoxT({ o: [0, 0, 0], d: [0, 0, -1] }, m)).toBeCloseTo(4);
    expect(rayBoxT({ o: [1.2, 0, 0], d: [0, 0, -1] }, m)).toBeNull();
    expect(rayBoxT({ o: [0, 0, -5], d: [0, 0, -1] }, m)).toBe(0);
    // rotated 45 deg about y: the corner reaches further
    const s = Math.sin(Math.PI / 8);
    const c = Math.cos(Math.PI / 8);
    const r = composeTRS([0, 0, -5], [0, s, 0, c], [1, 1, 1]);
    expect(rayBoxT({ o: [0.6, 0, 0], d: [0, 0, -1] }, r)).not.toBeNull();
    expect(
      rayBoxT({ o: [0.6, 0, 0], d: [0, 0, -1] }, composeTRS([0, 0, -5], [0, 0, 0, 1], [1, 1, 1])),
    ).toBeNull();
  });

  it('M1a: raySphereT: the inscribed sphere, scaled with the matrix; corners of the box miss', () => {
    const m = composeTRS([0, 0, -5], [0, 0, 0, 1], [2, 2, 2]); // radius 1
    expect(raySphereT({ o: [0, 0, 0], d: [0, 0, -1] }, m)).toBeCloseTo(4);
    expect(raySphereT({ o: [0.6, 0, 0], d: [0, 0, -1] }, m)).toBeCloseTo(4.2);
    expect(raySphereT({ o: [0.9, 0.9, 0], d: [0, 0, -1] }, m)).toBeNull(); // inside the box only
    expect(raySphereT({ o: [0, 0, 0], d: [0, 0, 1] }, m)).toBeNull(); // behind
    expect(raySphereT({ o: [0, 0, -5], d: [0, 0, -1] }, m)).toBe(0); // from inside
    // an ellipsoid: 4 m wide, 1 m high
    const e = composeTRS([0, 0, -5], [0, 0, 0, 1], [4, 1, 1]);
    expect(raySphereT({ o: [1.8, 0, 0], d: [0, 0, -1] }, e)).not.toBeNull();
    expect(raySphereT({ o: [0, 0.6, 0], d: [0, 0, -1] }, e)).toBeNull();
  });

  it('picks the nearest entity under the cursor through the frame camera; empty -> null', () => {
    const vc = vcOf([0, 0, 10]);
    const near = { id: 'near', world: composeTRS([0, 0, 2], [0, 0, 0, 1], [1, 1, 1]) };
    const far = { id: 'far', world: composeTRS([0, 0, -2], [0, 0, 0, 1], [1, 1, 1]) };
    const side = { id: 'side', world: composeTRS([3, 0, 0], [0, 0, 0, 1], [1, 1, 1]) };
    const items = [far, near, side];
    expect(pickEntity(screenRay(vc, W / 2, H / 2)!, items)?.id).toBe('near');
    const s = projectPoint(vc, [3, 0, 0])!;
    expect(pickEntity(screenRay(vc, s.x, s.y)!, items)?.id).toBe('side');
    expect(pickEntity(screenRay(vc, 5, 5)!, items)).toBeNull();
  });

  it('box corners: 8, spanning the scaled cube', () => {
    const c = boxCorners(composeTRS([1, 0, 0], [0, 0, 0, 1], [2, 4, 6]));
    expect(c).toHaveLength(8);
    expect(Math.min(...c.map((p) => p[1]))).toBeCloseTo(-2);
    expect(Math.max(...c.map((p) => p[2]))).toBeCloseTo(3);
  });
});

function sub3(a: V3, b: V3): V3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function crossV(a: V3, b: V3): V3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function normalizeV(a: V3): V3 {
  const l = Math.hypot(...a);
  return [a[0] / l, a[1] / l, a[2] / l];
}
