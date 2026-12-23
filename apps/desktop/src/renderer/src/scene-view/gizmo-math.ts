/**
 * EDITOR window, Scene view tab (SC04, decision 0014): the move gizmo's math, pure (no DOM).
 *
 * Coordinates: "screen" = CSS pixels inside the tab's picture (x right, y down, 0..width x
 * 0..height); the camera is the one the shown frame was rendered with (`SceneFrameCamera`, sent
 * with every frame by the output), so hit-tests and picks match the picture exactly.
 *
 * - `createViewCamera`: view x projection, its inverse, screen <-> world (`projectPoint`,
 *   `screenRay`), world size of one screen pixel at a point (`worldPerPixel`: constant screen
 *   size of the gizmo).
 * - Gizmo: three axis arrows (`x`, `y`, `z`) and three plane handles (`xy`, `yz`, `xz`) at the
 *   selected entity's world position, in world or local axes (`gizmoBasis`), `gizmoLayout` = their
 *   screen geometry, `hitGizmo` = the handle under the pointer (planes first, then the nearest
 *   axis within `GIZMO.hitPx`).
 * - Drag: `beginGizmoDrag` remembers where the pointer ray met the axis line (closest point
 *   between the two lines) or the handle's plane; `dragGizmo` gives the new world position for a
 *   later ray (+ Cmd snapping: absolute grid in world axes, relative increments in local axes).
 * - `localPosition`: a world position -> the entity's local `transform.t` (inverse parent world).
 * - Picking: `pickEntity` = nearest hit of the ray against each entity's bounds (the unit cube
 *   -0.5..0.5 x its world matrix, or the sphere of radius 0.5 in it; tested in the entity's local
 *   space).
 *
 * Plain data + functions.
 */
import type { SceneFrameCamera } from '../host/scene-tab-stream';

export type V3 = [number, number, number];
export type V2 = { x: number; y: number };
/** Origin + unit direction (world). */
export type Ray = { o: V3; d: V3 };
type M4 = ArrayLike<number>;

/** `screen` (G403): the circle at the origin that moves the entity in the screen plane (UE). */
export type Handle = 'x' | 'y' | 'z' | 'xy' | 'yz' | 'xz' | 'screen';
export const AXIS_HANDLES: readonly Handle[] = ['x', 'y', 'z'];
export const PLANE_HANDLES: readonly Handle[] = ['xy', 'yz', 'xz'];

/** Screen sizes (CSS px). */
export const GIZMO = {
  /** Axis arrow length. */
  axisPx: 96,
  /** Arrow head length / half width. */
  headPx: 18,
  headHalfPx: 5,
  /** G403: radius of the screen-plane circle at the origin (hit and drawn). */
  screenPx: 9,
  /** Plane handle square: from / to this fraction of the axis length along both of its axes. */
  planeFrom: 0.18,
  planeTo: 0.42,
  /** Pointer distance to an axis that still hits it. */
  hitPx: 8,
  /** An axis whose screen length is below this (seen end-on) is hidden and not hit. */
  minAxisPx: 14,
  /** A plane whose screen area is below this (seen edge-on) is hidden and not hit. */
  minPlaneAreaPx: 60,
} as const;

/** Snap step default (world units, Cmd held while dragging). */
export const DEFAULT_SNAP_STEP = 0.25;

// --- vectors ------------------------------------------------------------------------------------

export const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const length = (a: V3): number => Math.hypot(a[0], a[1], a[2]);
export function normalize(a: V3): V3 | null {
  const l = length(a);
  return l > 1e-12 ? scale(a, 1 / l) : null;
}

// --- 4x4 (column-major, m[col * 4 + row]) --------------------------------------------------------

export function mul4(a: M4, b: M4): Float64Array {
  const out = new Float64Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r]! * b[c * 4 + k]!;
      out[c * 4 + r] = s;
    }
  return out;
}

/** Inverse, or null when singular. */
export function inv4(m: M4): Float64Array | null {
  const a = Array.from({ length: 16 }, (_, i) => m[i]!);
  const [a00, a01, a02, a03, a10, a11, a12, a13, a20, a21, a22, a23, a30, a31, a32, a33] = a as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;
  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-20) return null;
  const k = 1 / det;
  return new Float64Array([
    (a11 * b11 - a12 * b10 + a13 * b09) * k,
    (a02 * b10 - a01 * b11 - a03 * b09) * k,
    (a31 * b05 - a32 * b04 + a33 * b03) * k,
    (a22 * b04 - a21 * b05 - a23 * b03) * k,
    (a12 * b08 - a10 * b11 - a13 * b07) * k,
    (a00 * b11 - a02 * b08 + a03 * b07) * k,
    (a32 * b02 - a30 * b05 - a33 * b01) * k,
    (a20 * b05 - a22 * b02 + a23 * b01) * k,
    (a10 * b10 - a11 * b08 + a13 * b06) * k,
    (a01 * b08 - a00 * b10 - a03 * b06) * k,
    (a30 * b04 - a31 * b02 + a33 * b00) * k,
    (a21 * b02 - a20 * b04 - a23 * b00) * k,
    (a11 * b07 - a10 * b09 - a12 * b06) * k,
    (a00 * b09 - a01 * b07 + a02 * b06) * k,
    (a31 * b01 - a30 * b03 - a32 * b00) * k,
    (a20 * b03 - a21 * b01 + a22 * b00) * k,
  ]);
}

/** m * (x, y, z, w). */
export function xform4(
  m: M4,
  x: number,
  y: number,
  z: number,
  w: number,
): [number, number, number, number] {
  return [
    m[0]! * x + m[4]! * y + m[8]! * z + m[12]! * w,
    m[1]! * x + m[5]! * y + m[9]! * z + m[13]! * w,
    m[2]! * x + m[6]! * y + m[10]! * z + m[14]! * w,
    m[3]! * x + m[7]! * y + m[11]! * z + m[15]! * w,
  ];
}

/** m * (p, 1) / w. */
export function xformPoint(m: M4, p: V3): V3 {
  const [x, y, z, w] = xform4(m, p[0], p[1], p[2], 1);
  return [x / w, y / w, z / w];
}

/** The translation column of a world matrix. */
export const translationOf = (m: M4): V3 => [m[12]!, m[13]!, m[14]!];

// --- camera ---------------------------------------------------------------------------------------

export type ViewCamera = {
  viewProj: Float64Array;
  invViewProj: Float64Array;
  /** proj[1][1] (= 1 / tan(fovY / 2) for a perspective projection). */
  focalY: number;
  /** The picture's CSS size. */
  width: number;
  height: number;
};

/** The shown frame's camera over a picture of `width` x `height` CSS px (null: unusable). */
export function createViewCamera(
  cam: SceneFrameCamera,
  width: number,
  height: number,
): ViewCamera | null {
  if (!(width > 0) || !(height > 0)) return null;
  const viewProj = mul4(cam.proj, cam.view);
  const invViewProj = inv4(viewProj);
  if (!invViewProj) return null;
  return { viewProj, invViewProj, focalY: cam.proj[5]!, width, height };
}

/** World -> screen (CSS px) + clip w (depth along the view); null behind the camera. */
export function projectPoint(vc: ViewCamera, p: V3): (V2 & { w: number }) | null {
  const [x, y, , w] = xform4(vc.viewProj, p[0], p[1], p[2], 1);
  if (!(w > 1e-6)) return null;
  return { x: ((x / w + 1) / 2) * vc.width, y: ((1 - y / w) / 2) * vc.height, w };
}

/** The world ray through a screen point (from the near plane, away from the camera). */
export function screenRay(vc: ViewCamera, sx: number, sy: number): Ray | null {
  const nx = (sx / vc.width) * 2 - 1;
  const ny = 1 - (sy / vc.height) * 2;
  const near = xform4(vc.invViewProj, nx, ny, 0, 1);
  const mid = xform4(vc.invViewProj, nx, ny, 0.5, 1);
  if (Math.abs(near[3]) < 1e-12 || Math.abs(mid[3]) < 1e-12) return null;
  const o: V3 = [near[0] / near[3], near[1] / near[3], near[2] / near[3]];
  const m: V3 = [mid[0] / mid[3], mid[1] / mid[3], mid[2] / mid[3]];
  const d = normalize(sub(m, o));
  return d ? { o, d } : null;
}

/** World length of one screen pixel at `p` (null behind the camera). */
export function worldPerPixel(vc: ViewCamera, p: V3): number | null {
  const s = projectPoint(vc, p);
  if (!s || !(Math.abs(vc.focalY) > 1e-9)) return null;
  return (2 * s.w) / (Math.abs(vc.focalY) * vc.height);
}

// --- gizmo layout / hit-test ---------------------------------------------------------------------

export type Basis = [V3, V3, V3];
export const WORLD_BASIS: Basis = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

export type GizmoSpace = 'world' | 'local';

/** Gizmo axes: world axes, or the entity's own (its world matrix' normalised columns). */
export function gizmoBasis(world: M4, space: GizmoSpace): Basis {
  if (space === 'world') return WORLD_BASIS;
  const x = normalize([world[0]!, world[1]!, world[2]!]);
  const y = normalize([world[4]!, world[5]!, world[6]!]);
  const z = normalize([world[8]!, world[9]!, world[10]!]);
  return x && y && z ? [x, y, z] : WORLD_BASIS;
}

const AXIS_INDEX: Record<'x' | 'y' | 'z', 0 | 1 | 2> = { x: 0, y: 1, z: 2 };
/** The two axes of a plane handle. */
export const PLANE_AXES: Record<'xy' | 'yz' | 'xz', [0 | 1 | 2, 0 | 1 | 2]> = {
  xy: [0, 1],
  yz: [1, 2],
  xz: [0, 2],
};
export const isAxisHandle = (h: Handle): h is 'x' | 'y' | 'z' =>
  h === 'x' || h === 'y' || h === 'z';
const isPlaneHandle = (h: Handle): h is 'xy' | 'yz' | 'xz' => h in PLANE_AXES;

export type AxisLayout = { handle: 'x' | 'y' | 'z'; dir: V3; end: V2; visible: boolean };
export type PlaneLayout = {
  handle: 'xy' | 'yz' | 'xz';
  quad: [V2, V2, V2, V2];
  /** SV02d: the world corners `quad` is the projection of (the engine draws these). */
  world: [V3, V3, V3, V3];
  visible: boolean;
};
export type GizmoLayout = {
  origin: V2;
  /** SV02d: unit vector from the origin towards the camera (null: degenerate). */
  toEye: V3 | null;
  /** World length of an axis arrow (constant screen size). */
  worldLength: number;
  basis: Basis;
  axes: AxisLayout[];
  planes: PlaneLayout[];
};

/** Screen geometry of the gizmo at `origin` (null when the origin is behind the camera). */
export function gizmoLayout(vc: ViewCamera, origin: V3, basis: Basis): GizmoLayout | null {
  const o = projectPoint(vc, origin);
  const wpp = worldPerPixel(vc, origin);
  if (!o || wpp === null) return null;
  const L = GIZMO.axisPx * wpp;
  const axes: AxisLayout[] = [];
  for (const handle of ['x', 'y', 'z'] as const) {
    const dir = basis[AXIS_INDEX[handle]];
    const e = projectPoint(vc, add(origin, scale(dir, L)));
    const end = e ?? o;
    const visible = !!e && Math.hypot(end.x - o.x, end.y - o.y) >= GIZMO.minAxisPx;
    axes.push({ handle, dir, end: { x: end.x, y: end.y }, visible });
  }
  // the camera's side of the gizmo: plane squares are flipped towards it (Unity)
  const toEye = viewDirTowardsCamera(vc, origin);
  const planes: PlaneLayout[] = [];
  for (const handle of ['xy', 'yz', 'xz'] as const) {
    const [i, j] = PLANE_AXES[handle];
    const a = scale(basis[i], toEye && dot(basis[i], toEye) < 0 ? -L : L);
    const b = scale(basis[j], toEye && dot(basis[j], toEye) < 0 ? -L : L);
    const corner = (u: number, v: number): V3 => add(origin, add(scale(a, u), scale(b, v)));
    const f = GIZMO.planeFrom;
    const t = GIZMO.planeTo;
    const world: [V3, V3, V3, V3] = [corner(f, f), corner(t, f), corner(t, t), corner(f, t)];
    const q = world.map((w) => projectPoint(vc, w));
    if (q.some((p) => !p)) {
      planes.push({ handle, quad: [o, o, o, o], world, visible: false });
      continue;
    }
    const quad = q.map((p) => ({ x: p!.x, y: p!.y })) as [V2, V2, V2, V2];
    planes.push({
      handle,
      quad,
      world,
      visible: Math.abs(polygonArea(quad)) >= GIZMO.minPlaneAreaPx,
    });
  }
  return { origin: { x: o.x, y: o.y }, toEye, worldLength: L, basis, axes, planes };
}

/** Unit vector from `p` towards the camera (null if degenerate). */
function viewDirTowardsCamera(vc: ViewCamera, p: V3): V3 | null {
  const s = projectPoint(vc, p);
  if (!s) return null;
  const r = screenRay(vc, s.x, s.y);
  return r ? scale(r.d, -1) : null;
}

export function polygonArea(q: readonly V2[]): number {
  let a = 0;
  for (let i = 0; i < q.length; i++) {
    const p = q[i]!;
    const n = q[(i + 1) % q.length]!;
    a += p.x * n.y - n.x * p.y;
  }
  return a / 2;
}

export function pointInPolygon(p: V2, q: readonly V2[]): boolean {
  let inside = false;
  for (let i = 0, j = q.length - 1; i < q.length; j = i++) {
    const a = q[i]!;
    const b = q[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x)
      inside = !inside;
  }
  return inside;
}

export function distanceToSegment(p: V2, a: V2, b: V2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** The handle under the screen point: a plane square first, then the nearest axis in reach. */
export function hitGizmo(g: GizmoLayout, p: V2): Handle | null {
  // G403: the screen-plane circle at the origin wins (planes start 17 px away)
  if (Math.hypot(p.x - g.origin.x, p.y - g.origin.y) <= GIZMO.screenPx) return 'screen';
  for (const pl of g.planes) if (pl.visible && pointInPolygon(p, pl.quad)) return pl.handle;
  let best: Handle | null = null;
  let bestD: number = GIZMO.hitPx;
  for (const ax of g.axes) {
    if (!ax.visible) continue;
    const d = distanceToSegment(p, g.origin, ax.end);
    if (d <= bestD) {
      bestD = d;
      best = ax.handle;
    }
  }
  return best;
}

// --- drag -------------------------------------------------------------------------------------------

/**
 * The parameter along the line `p + s * a` (a unit) of its point closest to the ray; null when
 * the two are (nearly) parallel or that point is behind the ray's origin.
 */
export function closestOnAxis(p: V3, a: V3, ray: Ray): number | null {
  const w0 = sub(p, ray.o);
  const b = dot(a, ray.d);
  const denom = 1 - b * b;
  if (denom < 1e-6) return null;
  const da = dot(a, w0);
  const e = dot(ray.d, w0);
  const s = (b * e - da) / denom;
  const t = (e - b * da) / denom;
  return t > 0 ? s : null;
}

/** Where the ray meets the plane through `p` with normal `n` (null: parallel or behind). */
export function rayPlane(ray: Ray, p: V3, n: V3): V3 | null {
  const den = dot(ray.d, n);
  if (Math.abs(den) < 1e-6) return null;
  const t = dot(sub(p, ray.o), n) / den;
  return t > 0 ? add(ray.o, scale(ray.d, t)) : null;
}

export type Snap = { step: number; space: GizmoSpace };

export type GizmoDrag = {
  handle: Handle;
  /** The entity's world position when the drag started. */
  start: V3;
  basis: Basis;
  /** Axis: the start parameter along the axis; plane: the start hit point. */
  s0: number;
  hit0: V3;
  /** G403: the screen plane's normal (the pointer ray's direction at the start); else null. */
  n: V3 | null;
};

/** Start a drag of `handle` with the pointer ray (null when the ray misses it, e.g. edge-on). */
export function beginGizmoDrag(
  handle: Handle,
  start: V3,
  basis: Basis,
  ray: Ray,
): GizmoDrag | null {
  if (isAxisHandle(handle)) {
    const s0 = closestOnAxis(start, basis[AXIS_INDEX[handle]], ray);
    return s0 === null ? null : { handle, start, basis, s0, hit0: start, n: null };
  }
  if (handle === 'screen') {
    const n = normalize(ray.d);
    const hit0 = n && rayPlane(ray, start, n);
    return n && hit0 ? { handle, start, basis, s0: 0, hit0, n } : null;
  }
  if (!isPlaneHandle(handle)) return null;
  const [i, j] = PLANE_AXES[handle];
  const n = normalize(cross(basis[i], basis[j]));
  const hit0 = n && rayPlane(ray, start, n);
  return hit0 ? { handle, start, basis, s0: 0, hit0, n: null } : null;
}

const snapTo = (v: number, step: number) => Math.round(v / step) * step;

/**
 * The entity's new world position for the pointer ray now (null: the ray does not meet the
 * axis / plane: keep the last position). `snap`: world axes = the moved coordinates land on the
 * world grid of `step`; local axes = the move along each axis is a multiple of `step`.
 */
export function dragGizmo(d: GizmoDrag, ray: Ray, snap: Snap | null = null): V3 | null {
  const step = snap && snap.step > 0 ? snap.step : 0;
  if (isAxisHandle(d.handle)) {
    const k = AXIS_INDEX[d.handle];
    const a = d.basis[k];
    const s = closestOnAxis(d.start, a, ray);
    if (s === null) return null;
    let ds = s - d.s0;
    if (step && snap!.space === 'local') ds = snapTo(ds, step);
    const p = add(d.start, scale(a, ds));
    if (step && snap!.space === 'world') p[k] = snapTo(p[k], step);
    return p;
  }
  if (d.handle === 'screen') {
    // G403: the plane through the start facing the camera at the press; all three axes move
    const hit = d.n && rayPlane(ray, d.start, d.n);
    if (!hit) return null;
    const delta = sub(hit, d.hit0);
    const da = d.basis.map((a) => {
      const v = dot(delta, a);
      return step && snap!.space === 'local' ? snapTo(v, step) : v;
    });
    const p = add(
      d.start,
      add(scale(d.basis[0], da[0]!), add(scale(d.basis[1], da[1]!), scale(d.basis[2], da[2]!))),
    );
    if (step && snap!.space === 'world') for (let k = 0; k < 3; k++) p[k] = snapTo(p[k]!, step);
    return p;
  }
  if (!isPlaneHandle(d.handle)) return null;
  const [i, j] = PLANE_AXES[d.handle];
  const n = normalize(cross(d.basis[i], d.basis[j]));
  const hit = n && rayPlane(ray, d.start, n);
  if (!hit) return null;
  const delta = sub(hit, d.hit0);
  let da = dot(delta, d.basis[i]);
  let db = dot(delta, d.basis[j]);
  if (step && snap!.space === 'local') {
    da = snapTo(da, step);
    db = snapTo(db, step);
  }
  const p = add(d.start, add(scale(d.basis[i], da), scale(d.basis[j], db)));
  if (step && snap!.space === 'world') {
    p[i] = snapTo(p[i], step);
    p[j] = snapTo(p[j], step);
  }
  return p;
}

/** A world position -> the local translation under `parentWorld` (null = a root). */
export function localPosition(parentWorld: M4 | null, world: V3): V3 | null {
  if (!parentWorld) return [world[0], world[1], world[2]];
  const inv = inv4(parentWorld);
  return inv ? xformPoint(inv, world) : null;
}

// --- picking ------------------------------------------------------------------------------------

/** `round`: the unit cube's inscribed sphere instead of the cube (a sphere mesh, M1a). */
export type Pickable = { id: string; world: M4; round?: boolean };

/** Ray parameter (world units) where the ray enters the unit cube x `world`, or null. */
export function rayBoxT(ray: Ray, world: M4): number | null {
  const inv = inv4(world);
  if (!inv) return null;
  // the ray in the entity's local space; t stays the world ray's parameter (d not renormalised)
  const [ox, oy, oz] = xform4(inv, ray.o[0], ray.o[1], ray.o[2], 1);
  const [dx, dy, dz] = xform4(inv, ray.d[0], ray.d[1], ray.d[2], 0);
  let t0 = 0;
  let t1 = Infinity;
  const o = [ox, oy, oz];
  const d = [dx, dy, dz];
  for (let k = 0; k < 3; k++) {
    const ok = o[k]!;
    const dk = d[k]!;
    if (Math.abs(dk) < 1e-12) {
      if (ok < -0.5 || ok > 0.5) return null;
      continue;
    }
    let a = (-0.5 - ok) / dk;
    let b = (0.5 - ok) / dk;
    if (a > b) [a, b] = [b, a];
    t0 = Math.max(t0, a);
    t1 = Math.min(t1, b);
    if (t0 > t1) return null;
  }
  return t0;
}

/** Ray parameter (world units) where the ray enters the sphere of radius 0.5 x `world`, or null. */
export function raySphereT(ray: Ray, world: M4): number | null {
  const inv = inv4(world);
  if (!inv) return null;
  // local space, d not renormalised (as rayBoxT): |o + t d| = 0.5
  const o = xform4(inv, ray.o[0], ray.o[1], ray.o[2], 1);
  const d = xform4(inv, ray.d[0], ray.d[1], ray.d[2], 0);
  const a = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
  const b = o[0] * d[0] + o[1] * d[1] + o[2] * d[2];
  const c = o[0] * o[0] + o[1] * o[1] + o[2] * o[2] - 0.25;
  if (c <= 0) return 0; // starts inside
  const disc = b * b - a * c;
  if (a <= 0 || b >= 0 || disc < 0) return null;
  return (-b - Math.sqrt(disc)) / a;
}

/** The nearest entity the ray hits (null: none). */
export function pickEntity(ray: Ray, items: readonly Pickable[]): { id: string; t: number } | null {
  let best: { id: string; t: number } | null = null;
  for (const it of items) {
    const t = it.round ? raySphereT(ray, it.world) : rayBoxT(ray, it.world);
    if (t !== null && (!best || t < best.t)) best = { id: it.id, t };
  }
  return best;
}

/** The 8 corners of the unit cube x `world` (wire box of the selection highlight). */
export function boxCorners(world: M4): V3[] {
  const out: V3[] = [];
  for (const x of [-0.5, 0.5])
    for (const y of [-0.5, 0.5])
      for (const z of [-0.5, 0.5]) out.push(xformPoint(world, [x, y, z]));
  return out;
}
