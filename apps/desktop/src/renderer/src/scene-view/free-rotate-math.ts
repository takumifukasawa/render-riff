/**
 * EDITOR window, Scene view tab (SV02i, user 2026-12-05 "drag the surface of the gizmo's sphere and
 * rotate it freely"): the Rotate tool's free (trackball) rotate, pure (no DOM). Same coordinates as
 * gizmo-math.ts (screen = CSS px of the picture, the camera of the shown frame).
 *
 * - Sphere: centred on the entity, the world radius of the axis rings (`ROTATE.radiusPx` on
 *   screen), so the axis rings lie on it. Its screen outline (`silhouette`) is found per direction
 *   round the projected centre where the pointer ray just grazes the sphere (works for any
 *   projection); the same outline is drawn (2D overlay and engine mesh) and hit-tested.
 * - Hit: inside the outline (`hitFree`). The rings keep priority: the caller tests them first.
 * - Drag (arcball, Shoemake): each pointer ray maps to a unit vector from the centre: where it
 *   meets the sphere's front, or, outside the outline, towards the ray's closest approach (the rim).
 *   Each move composes the rotation that takes the last vector to the new one, so the grabbed
 *   point stays under the pointer while the pointer is on the sphere, a drag across the centre
 *   tumbles about the screen axes and a drag round the rim rolls about the view direction. The
 *   result is a world-space rotation about the centre (rotate-math.ts `rotateLocal` applies it).
 *   No Cmd snap (a free rotation has no single angle to snap).
 *
 * Plain data + functions.
 */
import {
  add,
  cross,
  dot,
  normalize,
  projectPoint,
  scale,
  screenRay,
  sub,
  type Ray,
  type V2,
  type V3,
  type ViewCamera,
} from './gizmo-math';
import {
  hitRing,
  quatMul,
  quatNormalize,
  type Quat,
  type RingHandle,
  type RotateLayout,
} from './rotate-math';

export type FreeHandle = 'rf';
export const FREE_HANDLE: FreeHandle = 'rf';
export const isFreeHandle = (h: unknown): h is FreeHandle => h === FREE_HANDLE;

export const FREE_ROTATE = {
  /** Points of the outline. */
  segments: 64,
  /** Hint opacity (normal / hovered or dragged). */
  fill: 0.07,
  fillHot: 0.18,
} as const;

export type FreeSphere = {
  /** World centre and radius. */
  center: V3;
  radius: number;
  /** Projected centre. */
  origin: V2;
  /** The screen outline (closed polygon, `FREE_ROTATE.segments` points, not repeated). */
  outline: V2[];
  /** World points of `outline` (where each grazing ray passes the sphere). */
  world: V3[];
};

/** The point of `ray` closest to `p`. */
function closestOnRay(ray: Ray, p: V3): V3 {
  return add(ray.o, scale(ray.d, dot(sub(p, ray.o), ray.d)));
}

/** The screen outline of the sphere (null: the centre is behind the camera / degenerate). */
export function freeSphere(vc: ViewCamera, center: V3, radius: number): FreeSphere | null {
  const o = projectPoint(vc, center);
  if (!o || !(radius > 0)) return null;
  const n = FREE_ROTATE.segments;
  const outline: V2[] = [];
  const world: V3[] = [];
  const miss = (x: number, y: number): number | null => {
    const r = screenRay(vc, x, y);
    if (!r) return null;
    const c = closestOnRay(r, center);
    return Math.hypot(...sub(c, center)) - radius;
  };
  // the outline is well inside this (the rings are `ROTATE.radiusPx` from the centre)
  const far = Math.max(vc.width, vc.height) * 4;
  for (let k = 0; k < n; k++) {
    const a = (k / n) * Math.PI * 2;
    const dx = Math.cos(a);
    const dy = Math.sin(a);
    let lo = 0;
    let hi = far;
    for (let it = 0; it < 32; it++) {
      const mid = (lo + hi) / 2;
      const m = miss(o.x + dx * mid, o.y + dy * mid);
      if (m === null) return null;
      if (m < 0) lo = mid;
      else hi = mid;
    }
    const p = { x: o.x + dx * lo, y: o.y + dy * lo };
    const r = screenRay(vc, p.x, p.y);
    if (!r) return null;
    outline.push(p);
    world.push(closestOnRay(r, center));
  }
  return { center, radius, origin: { x: o.x, y: o.y }, outline, world };
}

/** The rotate layout with its free-rotate sphere (the axis rings' world radius). */
export function withFreeSphere(vc: ViewCamera, r: RotateLayout, center: V3): RotateLayout {
  return { ...r, sphere: freeSphere(vc, center, r.worldRadius) };
}

/** The point is inside the sphere's outline (even-odd). */
export function hitFree(s: FreeSphere, p: V2): boolean {
  const q = s.outline;
  let inside = false;
  for (let i = 0, j = q.length - 1; i < q.length; j = i++) {
    const a = q[i]!;
    const b = q[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x)
      inside = !inside;
  }
  return inside;
}

/** The Rotate tool's handle under the point: a ring first (they keep priority), else the sphere. */
export function hitRotate(g: RotateLayout, p: V2): RingHandle | FreeHandle | null {
  const ring = hitRing(g, p);
  if (ring) return ring;
  return g.sphere && hitFree(g.sphere, p) ? FREE_HANDLE : null;
}

/** A point on the sphere clear of every ring (where a mouse grabs it; test hook), or null. */
export function freeGrabPoint(g: RotateLayout): V2 | null {
  const s = g.sphere;
  if (!s) return null;
  for (const f of [0.35, 0.5, 0.2, 0.65])
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2 + 0.3;
      const r = s.outline.reduce(
        (m, q) => Math.min(m, Math.hypot(q.x - s.origin.x, q.y - s.origin.y)),
        Infinity,
      );
      const p = { x: s.origin.x + Math.cos(a) * r * f, y: s.origin.y + Math.sin(a) * r * f };
      if (hitRotate(g, p) === FREE_HANDLE) return p;
    }
  return null;
}

/** The unit arcball vector of a ray: its front hit on the sphere, else towards the rim. */
export function arcballVector(center: V3, radius: number, ray: Ray): V3 | null {
  const c = closestOnRay(ray, center);
  const off = sub(c, center);
  const d2 = dot(off, off);
  if (d2 < radius * radius) {
    const hit = sub(c, scale(ray.d, Math.sqrt(radius * radius - d2)));
    return normalize(sub(hit, center));
  }
  return normalize(off);
}

/** The shortest rotation taking unit `a` to unit `b`. */
export function quatFromTo(a: V3, b: V3): Quat {
  const c = cross(a, b);
  const s = Math.hypot(...c);
  const angle = Math.atan2(s, dot(a, b));
  if (s < 1e-12) return [0, 0, 0, 1];
  const h = Math.sin(angle / 2) / s;
  return [c[0] * h, c[1] * h, c[2] * h, Math.cos(angle / 2)];
}

export type FreeRotateDrag = {
  center: V3;
  radius: number;
  /** The last arcball vector and the world rotation so far. */
  last: V3;
  total: Quat;
};

/** Start a free rotate with the pointer ray `ray` (null: degenerate). */
export function beginFreeRotate(center: V3, radius: number, ray: Ray): FreeRotateDrag | null {
  const v = arcballVector(center, radius, ray);
  return v ? { center, radius, last: v, total: [0, 0, 0, 1] } : null;
}

/** The world rotation since the start for the pointer ray now (null: degenerate, keep the last). */
export function dragFreeRotate(d: FreeRotateDrag, ray: Ray): Quat | null {
  const v = arcballVector(d.center, d.radius, ray);
  if (!v) return null;
  d.total = quatNormalize(quatMul(quatFromTo(d.last, v), d.total));
  d.last = v;
  return d.total;
}
