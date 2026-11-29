/**
 * EDITOR window, Scene view tab (G401, decision 0015 "Lights in the Scene view", "Cameras"): the
 * light and camera helpers as world-space line segments, drawn on the overlay canvas from the
 * shown frame's camera (gizmo-draw.ts) while Gizmos is on. Pure.
 *
 * - Directional / Spot light: a direction arrow along the light's local -Z (always; constant
 *   screen length, like the move gizmo).
 * - Selected Point light (G402): the range sphere as 3 great circles (world planes) at its `range`
 *   (solid). Range 0 / absent = no limit: no sphere is real, so a DASHED hint sphere is drawn at
 *   the radius where its irradiance falls to `POINT_RANGE_IRRADIANCE` (`intensity / r^2`; a
 *   param-driven intensity uses `FALLBACK_RANGE`).
 * - Selected Spot light: the outer cone (4 lines apex -> rim + the rim circle at the range) and the
 *   inner cone dashed (same shape at the inner angle). Range 0 (inverse square only) uses the point
 *   light's rule.
 * - Main Camera (G402): the frustum of the view the Game view rendered this frame (blended pose +
 *   lens), near and far planes as rectangles, in its own colour (`cameraMain`); the far plane is
 *   DASHED so a far clip of 100 m or more reads as "limit" rather than as geometry. No distance
 *   fade. It is drawn after, so a settled live camera's blue frustum sits under it.
 * - Virtual / iPhone Cameras: the frustum from the camera's runtime pose + projection as the Game
 *   view uses them (sent with the frame: lens fov / near / far, the game view's aspect); the live
 *   one in the live colour.
 *
 * `projectSegment` clips a segment at the near plane, so lines that pass behind the Scene view
 * camera are still drawn up to it.
 */
import type { Entity, Mat4 } from '@render-riff/scene';
import {
  add,
  cross,
  inv4,
  normalize,
  scale,
  sub,
  translationOf,
  worldPerPixel,
  xform4,
  xformPoint,
  type V2,
  type V3,
  type ViewCamera,
} from './gizmo-math';

export type HelperStyle =
  | 'light'
  | 'lightSelected'
  | 'camera'
  | 'cameraLive'
  | 'cameraMain'
  /** C403: the authored-pose frustum of a behaviour-driven camera (dashed, translucent). */
  | 'ghost';
export type HelperLine = {
  a: V3;
  b: V3;
  style: HelperStyle;
  dashed?: boolean;
  /** Draw an arrow head at `b` (screen space). */
  arrow?: boolean;
};

export const HELPER = {
  /** The light direction arrow's screen length (CSS px). */
  arrowPx: 70,
  /** Segments of a full circle. */
  circleSegments: 64,
} as const;
/** A point light's helper radius: where `intensity / r^2` falls to this. */
export const POINT_RANGE_IRRADIANCE = 0.1;
/** Radius when the intensity is not a literal number (param-driven). */
export const FALLBACK_RANGE = 2;

/** The local -Z axis of a world matrix (where a light shines / a camera looks), unit. */
export function forwardOf(world: Mat4): V3 | null {
  return normalize([-world[8]!, -world[9]!, -world[10]!]);
}

/** Two unit vectors perpendicular to `d` and to each other. */
function perpendiculars(d: V3): [V3, V3] {
  const ref: V3 = Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u = normalize(cross(d, ref)) ?? [1, 0, 0];
  const v = normalize(cross(d, u)) ?? [0, 0, 1];
  return [u, v];
}

/** A circle (centre, radius, in the plane spanned by unit `u`, `v`) as segments. */
export function circleLines(
  c: V3,
  r: number,
  u: V3,
  v: V3,
  style: HelperStyle,
  dashed = false,
): HelperLine[] {
  const n = HELPER.circleSegments;
  const pt = (i: number): V3 => {
    const a = (i / n) * Math.PI * 2;
    return add(c, add(scale(u, r * Math.cos(a)), scale(v, r * Math.sin(a))));
  };
  const out: HelperLine[] = [];
  for (let i = 0; i < n; i++) out.push({ a: pt(i), b: pt(i + 1), style, dashed });
  return out;
}

/** The helper radius of a point light / a spot light without a range. */
export function pointRange(intensity: unknown): number {
  return typeof intensity === 'number' && Number.isFinite(intensity) && intensity > 0
    ? Math.sqrt(intensity / POINT_RANGE_IRRADIANCE)
    : FALLBACK_RANGE;
}

const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/** A cone from `apex` along unit `dir`, half angle `angle`, slant length `range`. */
function coneLines(
  apex: V3,
  dir: V3,
  angle: number,
  range: number,
  style: HelperStyle,
  dashed: boolean,
): HelperLine[] {
  const [u, v] = perpendiculars(dir);
  const c = add(apex, scale(dir, range * Math.cos(angle)));
  const r = range * Math.sin(angle);
  const out = circleLines(c, r, u, v, style, dashed);
  for (const w of [u, scale(u, -1), v, scale(v, -1)])
    out.push({ a: apex, b: add(c, scale(w, r)), style, dashed });
  return out;
}

/** A light's helpers (empty for anything else). */
export function lightHelpers(
  e: Entity,
  world: Mat4,
  selected: boolean,
  vc: ViewCamera,
): HelperLine[] {
  if (e.actor.type !== 'light') return [];
  const d = e.actor.data as Readonly<Record<string, unknown>>;
  const p = translationOf(world);
  const kind = e.actor.sub;
  const out: HelperLine[] = [];
  const dir = forwardOf(world);
  if ((kind === 'directional' || kind === 'spot') && dir) {
    const wpp = worldPerPixel(vc, p);
    if (wpp !== null)
      out.push({
        a: p,
        b: add(p, scale(dir, HELPER.arrowPx * wpp)),
        style: selected ? 'lightSelected' : 'light',
        arrow: true,
      });
  }
  if (!selected) return out;
  if (kind === 'point') {
    const range = num(d['range'], 0);
    const limited = range > 0;
    const r = limited ? range : pointRange(d['intensity']);
    const dashed = !limited;
    const X: V3 = [1, 0, 0];
    const Y: V3 = [0, 1, 0];
    const Z: V3 = [0, 0, 1];
    out.push(
      ...circleLines(p, r, X, Y, 'lightSelected', dashed),
      ...circleLines(p, r, Y, Z, 'lightSelected', dashed),
      ...circleLines(p, r, X, Z, 'lightSelected', dashed),
    );
  } else if (kind === 'spot' && dir) {
    const range = num(d['range'], 0) > 0 ? num(d['range'], 0) : pointRange(d['intensity']);
    const outer = num(d['outerAngle'], 0.6);
    const inner = Math.min(outer, num(d['innerAngle'], 0.35));
    out.push(...coneLines(p, dir, outer, range, 'lightSelected', false));
    out.push(...coneLines(p, dir, inner, range, 'lightSelected', true));
  }
  return out;
}

/**
 * A camera's frustum (camera-to-world + projection, WebGPU depth 0..1): the near and far
 * rectangles and the 4 edges between them.
 */
export function frustumLines(
  c2w: ArrayLike<number>,
  proj: ArrayLike<number>,
  live: boolean,
  main = false,
) {
  const inv = inv4(proj);
  if (!inv) return [];
  const style: HelperStyle = main ? 'cameraMain' : live ? 'cameraLive' : 'camera';
  const corner = (x: number, y: number, z: number): V3 => {
    const [cx, cy, cz, cw] = xform4(inv, x, y, z, 1);
    return xformPoint(c2w, [cx / cw, cy / cw, cz / cw]);
  };
  const ring = (z: number) => [
    corner(-1, -1, z),
    corner(1, -1, z),
    corner(1, 1, z),
    corner(-1, 1, z),
  ];
  const n = ring(0);
  const f = ring(1);
  const out: HelperLine[] = [];
  for (let i = 0; i < 4; i++) {
    out.push({ a: n[i]!, b: n[(i + 1) % 4]!, style });
    out.push({ a: f[i]!, b: f[(i + 1) % 4]!, style, ...(main ? { dashed: true } : {}) });
    out.push({ a: n[i]!, b: f[i]!, style });
  }
  // the up side: a small triangle over the near rectangle's top edge (which way is up)
  const top = sub(n[3]!, n[0]!);
  const mid = scale(add(n[2]!, n[3]!), 0.5);
  out.push(
    { a: n[3]!, b: add(mid, scale(top, 0.4)), style },
    { a: add(mid, scale(top, 0.4)), b: n[2]!, style },
  );
  return out;
}

/**
 * C403: the ghost frustum of a behaviour-driven camera: its AUTHORED pose (`c2w`, scale stripped)
 * with the lens the frame carries, every line dashed in the ghost style.
 */
export function ghostFrustumLines(c2w: ArrayLike<number>, proj: ArrayLike<number>): HelperLine[] {
  return frustumLines(c2w, proj, false).map((l) => ({ ...l, style: 'ghost', dashed: true }));
}

/** World segment -> screen segment, clipped at the near plane (null: wholly behind). */
export function projectSegment(vc: ViewCamera, a: V3, b: V3): [V2, V2] | null {
  const ca = xform4(vc.viewProj, a[0], a[1], a[2], 1);
  const cb = xform4(vc.viewProj, b[0], b[1], b[2], 1);
  const NEAR_W = 1e-3;
  if (ca[3] < NEAR_W && cb[3] < NEAR_W) return null;
  const clip = (p: number[], q: number[]) => {
    const t = (NEAR_W - p[3]!) / (q[3]! - p[3]!);
    return p.map((v, i) => v + (q[i]! - v) * t);
  };
  const pa = ca[3] < NEAR_W ? clip(ca, cb) : ca;
  const pb = cb[3] < NEAR_W ? clip(cb, ca) : cb;
  const toScreen = (c: number[]): V2 => ({
    x: ((c[0]! / c[3]! + 1) / 2) * vc.width,
    y: ((1 - c[1]! / c[3]!) / 2) * vc.height,
  });
  return [toScreen(pa), toScreen(pb)];
}
