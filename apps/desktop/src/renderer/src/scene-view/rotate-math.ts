/**
 * EDITOR window, Scene view tab (G401, decision 0015 "Rotate gizmo (Q42)"): the rotate gizmo's
 * math, pure (no DOM). Same coordinates as gizmo-math.ts (screen = CSS px of the picture, the
 * camera of the shown frame).
 *
 * - Rings: one per axis of the gizmo basis (world or local, the X toggle) around the entity's
 *   world position, radius `ROTATE.radiusPx` on screen; only the half facing the camera is drawn
 *   and hit (Unity). The view ring (`rv`, slightly larger) is a screen circle: rotation about the
 *   view direction.
 * - Hit: the nearest ring within `ROTATE.hitPx` of the pointer (front half), else none.
 * - Drag: the angle about the ring's axis. A ring seen face-on enough (|axis . view| >=
 *   `ROTATE.planeMinCos`) uses where the pointer ray meets the ring's plane (the ring follows the
 *   pointer round, unwrapped past 180 degrees); a ring seen edge-on uses the screen tangent at the
 *   grab point (pointer travel along it / radius). Cmd snaps the angle to `ROTATE.snapDeg`.
 * - Quaternions ([x, y, z, w], the scene's transform.r): `quatAxisAngle`, `quatMul`,
 *   `quatFromMatrix` (a world matrix's rotation, scale removed), `rotateLocal` = the new local
 *   rotation for a world-space rotation under a parent.
 *
 * Plain data + functions.
 */
import {
  add,
  cross,
  dot,
  normalize,
  projectPoint,
  rayPlane,
  scale,
  screenRay,
  sub,
  worldPerPixel,
  type Basis,
  type Ray,
  type V2,
  type V3,
  type ViewCamera,
} from './gizmo-math';
import type { FreeSphere } from './free-rotate-math';

export type RingHandle = 'rx' | 'ry' | 'rz' | 'rv';
export const RING_HANDLES: readonly RingHandle[] = ['rx', 'ry', 'rz', 'rv'];
export const isRingHandle = (h: string): h is RingHandle => (RING_HANDLES as string[]).includes(h);

export const ROTATE = {
  /** Axis ring radius (CSS px). */
  radiusPx: 80,
  /** View ring radius (CSS px). */
  viewRadiusPx: 96,
  hitPx: 8,
  segments: 72,
  /** Cmd snap (degrees). */
  snapDeg: 15,
  /** Below this |cos| between the ring axis and the view ray, drag along the screen tangent. */
  planeMinCos: 0.3,
} as const;

export type Quat = [number, number, number, number];
type M4 = ArrayLike<number>;

export type RingLayout = {
  handle: RingHandle;
  /** World axis (unit). */
  axis: V3;
  /** Screen polyline (segments + 1 points, closed). */
  points: V2[];
  /** Per segment: drawn / hit (faces the camera). */
  front: boolean[];
  /** World points of `points` (the tangent drag needs the grabbed one). */
  world: V3[];
};

export type RotateLayout = {
  origin: V2;
  /** World radius of the axis rings. */
  worldRadius: number;
  rings: RingLayout[];
  /** SV02i: the free-rotate sphere inside the axis rings (free-rotate-math.ts `withFreeSphere`). */
  sphere?: FreeSphere | null;
};

function perpendiculars(d: V3): [V3, V3] {
  const ref: V3 = Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u = normalize(cross(ref, d)) ?? [1, 0, 0];
  const v = normalize(cross(d, u)) ?? [0, 0, 1];
  return [u, v];
}

/** Unit vector from `p` towards the camera (null: degenerate). */
export function towardsEye(vc: ViewCamera, p: V3): V3 | null {
  const s = projectPoint(vc, p);
  if (!s) return null;
  const r = screenRay(vc, s.x, s.y);
  return r ? scale(r.d, -1) : null;
}

/** Screen geometry of the rotate gizmo at `origin` (null when the origin is behind the camera). */
export function rotateLayout(vc: ViewCamera, origin: V3, basis: Basis): RotateLayout | null {
  const o = projectPoint(vc, origin);
  const wpp = worldPerPixel(vc, origin);
  const eye = towardsEye(vc, origin);
  if (!o || wpp === null || !eye) return null;
  const R = ROTATE.radiusPx * wpp;
  const n = ROTATE.segments;
  const ring = (handle: RingHandle, axis: V3, r: number, all: boolean): RingLayout | null => {
    const [u, v] = perpendiculars(axis);
    const world: V3[] = [];
    const points: V2[] = [];
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * Math.PI * 2;
      const w = add(origin, add(scale(u, r * Math.cos(a)), scale(v, r * Math.sin(a))));
      const s = projectPoint(vc, w);
      if (!s) return null;
      world.push(w);
      points.push({ x: s.x, y: s.y });
    }
    const front: boolean[] = [];
    for (let i = 0; i < n; i++) {
      const mid = scale(add(sub(world[i]!, origin), sub(world[i + 1]!, origin)), 0.5);
      // a small tolerance keeps the silhouette of a face-on ring complete
      front.push(all || dot(mid, eye) >= -1e-9 * r);
    }
    return { handle, axis, points, front, world };
  };
  const rings: RingLayout[] = [];
  (['rx', 'ry', 'rz'] as const).forEach((h, i) => {
    const r = ring(h, basis[i]!, R, false);
    if (r) rings.push(r);
  });
  const view = ring('rv', eye, ROTATE.viewRadiusPx * wpp, true);
  if (view) rings.push(view);
  return { origin: { x: o.x, y: o.y }, worldRadius: R, rings };
}

function distanceToSegment(p: V2, a: V2, b: V2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Distance from `p` to the drawn part of a ring, and the nearest segment (Infinity: none). */
export function ringDistance(r: RingLayout, p: V2): { d: number; i: number } {
  let best = { d: Infinity, i: -1 };
  for (let i = 0; i < r.front.length; i++) {
    if (!r.front[i]) continue;
    const d = distanceToSegment(p, r.points[i]!, r.points[i + 1]!);
    if (d < best.d) best = { d, i };
  }
  return best;
}

/** The ring under the point (nearest within `ROTATE.hitPx`), or null. */
export function hitRing(g: RotateLayout, p: V2): RingHandle | null {
  let best: RingHandle | null = null;
  let bestD: number = ROTATE.hitPx;
  for (const r of g.rings) {
    const { d } = ringDistance(r, p);
    if (d <= bestD) {
      bestD = d;
      best = r.handle;
    }
  }
  return best;
}

/** A point on a ring's drawn part (the middle of its longest front run): where a mouse grabs it. */
export function ringGrabPoint(r: RingLayout): V2 | null {
  const n = r.front.length;
  let bestStart = -1;
  let bestLen = 0;
  for (let s = 0; s < n; s++) {
    if (!r.front[s] || r.front[(s - 1 + n) % n]) continue;
    let len = 0;
    while (len < n && r.front[(s + len) % n]) len++;
    if (len > bestLen) {
      bestLen = len;
      bestStart = s;
    }
  }
  if (bestStart < 0) {
    if (!r.front.every(Boolean)) return null;
    bestStart = 0;
    bestLen = n;
  }
  const i = (bestStart + Math.floor(bestLen / 2)) % n;
  const a = r.points[i]!;
  const b = r.points[i + 1]!;
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

// --- drag ---------------------------------------------------------------------------------------

export type RotateDrag = {
  handle: RingHandle;
  axis: V3;
  origin: V3;
  mode: 'plane' | 'tangent';
  /** plane: the start direction in the ring plane; the last raw angle and the unwrapped sum. */
  v0: V3;
  last: number;
  acc: number;
  /** tangent: the grab point, the unit screen tangent of increasing angle, px per radian. */
  p0: V2;
  tangent: V2;
  pxPerRad: number;
};

function planeAngle(d: RotateDrag, ray: Ray): number | null {
  const hit = rayPlane(ray, d.origin, d.axis);
  if (!hit) return null;
  const v = sub(hit, d.origin);
  if (dot(v, v) < 1e-18) return null;
  return Math.atan2(dot(cross(d.v0, v), d.axis), dot(d.v0, v));
}

/** Start dragging ring `r` with the pointer at `at` / its ray (null: cannot, e.g. no hit). */
export function beginRotateDrag(
  vc: ViewCamera,
  r: RingLayout,
  origin: V3,
  ray: Ray,
  at: V2,
): RotateDrag | null {
  const axis = r.axis;
  const facing = Math.abs(dot(axis, ray.d));
  const base: RotateDrag = {
    handle: r.handle,
    axis,
    origin,
    mode: 'plane',
    v0: [0, 0, 0],
    last: 0,
    acc: 0,
    p0: at,
    tangent: { x: 1, y: 0 },
    pxPerRad: ROTATE.radiusPx,
  };
  if (facing >= ROTATE.planeMinCos || r.handle === 'rv') {
    const hit = rayPlane(ray, origin, axis);
    const v0 = hit ? sub(hit, origin) : null;
    if (v0 && dot(v0, v0) > 1e-18) return { ...base, v0 };
  }
  // edge-on: the screen tangent at the grabbed point (increasing angle about the axis)
  const { i } = ringDistance(r, at);
  if (i < 0) return null;
  const q = r.world[i]!;
  const t = cross(axis, sub(q, origin));
  const a = projectPoint(vc, q);
  const b = projectPoint(vc, add(q, scale(t, 0.01)));
  if (!a || !b) return null;
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (len < 1e-9) return null;
  return { ...base, mode: 'tangent', tangent: { x: (b.x - a.x) / len, y: (b.y - a.y) / len } };
}

const DEG = Math.PI / 180;

/**
 * The rotation angle (radians, about `d.axis`, right-handed) for the pointer now; null: the ray
 * misses the ring plane (keep the last). `snap`: rounded to `ROTATE.snapDeg`.
 */
export function dragRotate(d: RotateDrag, ray: Ray, at: V2, snap: boolean): number | null {
  let angle: number;
  if (d.mode === 'plane') {
    const raw = planeAngle(d, ray);
    if (raw === null) return null;
    let delta = raw - d.last;
    if (delta > Math.PI) delta -= 2 * Math.PI;
    if (delta < -Math.PI) delta += 2 * Math.PI;
    d.acc += delta;
    d.last = raw;
    angle = d.acc;
  } else {
    angle = ((at.x - d.p0.x) * d.tangent.x + (at.y - d.p0.y) * d.tangent.y) / d.pxPerRad;
  }
  if (snap) angle = Math.round(angle / (ROTATE.snapDeg * DEG)) * ROTATE.snapDeg * DEG;
  return angle;
}

// --- quaternions ----------------------------------------------------------------------------

export function quatAxisAngle(axis: V3, angle: number): Quat {
  const n = normalize(axis) ?? [0, 0, 1];
  const s = Math.sin(angle / 2);
  return [n[0] * s, n[1] * s, n[2] * s, Math.cos(angle / 2)];
}

/** a * b (apply b, then a). */
export function quatMul(a: readonly number[], b: readonly number[]): Quat {
  const [ax, ay, az, aw] = a as Quat;
  const [bx, by, bz, bw] = b as Quat;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

export const quatConj = (q: readonly number[]): Quat => [-q[0]!, -q[1]!, -q[2]!, q[3]!];

export function quatNormalize(q: readonly number[]): Quat {
  const l = Math.hypot(q[0]!, q[1]!, q[2]!, q[3]!) || 1;
  return [q[0]! / l, q[1]! / l, q[2]! / l, q[3]! / l];
}

/**
 * SC1: the matrix mirrors (an odd number of negative scales: negative determinant). It is not a
 * rotation then, so `quatFromMatrix` must get it with one or three columns negated (`negateColumns`).
 */
export function isMirrored(m: M4): boolean {
  const col = (k: number): V3 => [m[k * 4]!, m[k * 4 + 1]!, m[k * 4 + 2]!];
  return dot(cross(col(0), col(1)), col(2)) < 0;
}

/** A copy of `m` with the first `n` of its axis columns (x, y, z) negated. */
export function negateColumns(m: M4, n: 1 | 3): Float64Array {
  const out = Float64Array.from(m);
  for (let i = 0; i < n * 4; i++) out[i] = -out[i]!;
  return out;
}

/** The rotation of a world matrix (columns normalised: scale removed; not mirrored), w >= 0. */
export function quatFromMatrix(m: M4): Quat {
  const col = (k: number): V3 => normalize([m[k * 4]!, m[k * 4 + 1]!, m[k * 4 + 2]!]) ?? [0, 0, 0];
  const [m00, m10, m20] = col(0);
  const [m01, m11, m21] = col(1);
  const [m02, m12, m22] = col(2);
  const tr = m00 + m11 + m22;
  let q: Quat;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    q = [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, s / 4];
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    q = [s / 4, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    q = [(m01 + m10) / s, s / 4, (m12 + m21) / s, (m02 - m20) / s];
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    q = [(m02 + m20) / s, (m12 + m21) / s, s / 4, (m10 - m01) / s];
  }
  q = quatNormalize(q);
  return q[3] < 0 ? [-q[0], -q[1], -q[2], -q[3]] : q;
}

/**
 * The local rotation after rotating the entity by `delta` in world space: a root = delta x r; a
 * child = P^-1 x delta x P x r (P = the parent's world rotation). SC1: a mirrored parent is -P with P
 * a rotation; the two signs cancel.
 */
export function rotateLocal(
  parentWorld: M4 | null,
  startLocal: readonly number[],
  delta: Quat,
): Quat {
  if (!parentWorld) return quatNormalize(quatMul(delta, startLocal));
  const p = quatFromMatrix(isMirrored(parentWorld) ? negateColumns(parentWorld, 3) : parentWorld);
  return quatNormalize(quatMul(quatConj(p), quatMul(delta, quatMul(p, startLocal))));
}
