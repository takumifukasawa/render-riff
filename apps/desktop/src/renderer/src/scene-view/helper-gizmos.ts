/**
 * EDITOR window, Scene view tab (G401, decision 0015 "Lights in the Scene view", "Cameras"): the
 * light and camera helpers as world-space line segments, drawn by the engine in the Scene view
 * (stage3/view/helper-pass.ts) while Gizmos is on. Pure.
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
 * - SV02h (Unity-like): every frustum (cameras, the Main Camera, C403 ghosts) keeps its real near
 *   plane, and the far side is capped for display relative to the Scene view's distance
 *   (`displayFarDepth`), so the box shape still reads when the real far is far outside the view.
 *   Lines only: SV02h's near / far plane fills were removed in SV02f (user 2026-12-05).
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
 * SV02h (user 2026-12-05, Unity-like): the frustum's far side as DRAWN. A camera keeps its real near
 * and far planes, but a far clip of hundreds of metres seen from a Scene view a few metres away
 * leaves the view and the frustum reads as 4 loose lines. So the far side is capped for display:
 *
 *   drawn far depth = min(far, max(viewMul * viewDistance, nearMul * near))
 *
 * where `viewDistance` is the distance from the Scene view camera (eye) to the frustum's camera.
 * The box then stays about as deep as the Scene view is far from it (it fits the view), grows as
 * the Scene view moves away, and shows the real far plane once that is within reach; it never comes
 * closer than `nearMul` x near (the far rectangle never sits on the near one). No eye (unknown) =
 * the real far. Depths are along the camera's view axis. Pure.
 */
export const FRUSTUM_CAP = { viewMul: 1.5, nearMul: 4 } as const;

/** The drawn far depth of a frustum (`FRUSTUM_CAP` rule above). */
export function displayFarDepth(near: number, far: number, viewDistance: number | null): number {
  if (viewDistance === null || !Number.isFinite(viewDistance)) return far;
  const cap = Math.max(FRUSTUM_CAP.viewMul * Math.max(0, viewDistance), FRUSTUM_CAP.nearMul * near);
  return Math.min(far, cap);
}

export type FrustumHelpers = {
  lines: HelperLine[];
  /** The far side as drawn (view-axis depth) and whether it is the cap, not the real far. */
  farDepth: number;
  capped: boolean;
};

export type FrustumOptions = {
  /** The Main Camera: the far rectangle dashed. */
  main?: boolean;
  /** Every line dashed (C403 ghost). */
  dashed?: boolean;
  /** The Scene view camera position (the far cap); absent / null: the real far. */
  eye?: V3 | null;
};

/**
 * A camera's frustum (camera-to-world + projection, WebGPU depth 0..1): the near and far
 * rectangles, the 4 edges between them and the up triangle. The far
 * side is capped for display (`displayFarDepth`): its corners slide along the real edges.
 */
export function frustumHelpers(
  c2w: ArrayLike<number>,
  proj: ArrayLike<number>,
  style: HelperStyle,
  o: FrustumOptions = {},
): FrustumHelpers {
  const inv = inv4(proj);
  const none: FrustumHelpers = { lines: [], farDepth: 0, capped: false };
  if (!inv) return none;
  // camera-space corners (looking down -Z)
  const local = (x: number, y: number, z: number): V3 => {
    const [cx, cy, cz, cw] = xform4(inv, x, y, z, 1);
    return [cx / cw, cy / cw, cz / cw];
  };
  const ring = (z: number) => [local(-1, -1, z), local(1, -1, z), local(1, 1, z), local(-1, 1, z)];
  const nl = ring(0);
  const fl = ring(1);
  const dn = -local(0, 0, 0)[2];
  const df = -local(0, 0, 1)[2];
  const pos = translationOf(c2w as Mat4);
  const eye = o.eye ?? null;
  const viewDistance = eye ? Math.hypot(eye[0] - pos[0], eye[1] - pos[1], eye[2] - pos[2]) : null;
  const farDepth = displayFarDepth(dn, df, viewDistance);
  const capped = farDepth < df - 1e-9 && df > dn;
  // depth is linear along each edge (a straight line in camera space)
  const t = capped ? (farDepth - dn) / (df - dn) : 1;
  const flc = capped ? fl.map((f, i) => add(nl[i]!, scale(sub(f, nl[i]!), t))) : fl;
  const n = nl.map((p) => xformPoint(c2w, p));
  const f = flc.map((p) => xformPoint(c2w, p));
  const all = o.dashed === true;
  const dash = all ? { dashed: true } : {};
  const farDash = all || o.main ? { dashed: true } : {};
  const lines: HelperLine[] = [];
  for (let i = 0; i < 4; i++) {
    lines.push({ a: n[i]!, b: n[(i + 1) % 4]!, style, ...dash });
    lines.push({ a: f[i]!, b: f[(i + 1) % 4]!, style, ...farDash });
    lines.push({ a: n[i]!, b: f[i]!, style, ...dash });
  }
  // the up side: a small triangle over the near rectangle's top edge (which way is up)
  const top = sub(n[3]!, n[0]!);
  const mid = scale(add(n[2]!, n[3]!), 0.5);
  lines.push(
    { a: n[3]!, b: add(mid, scale(top, 0.4)), style, ...dash },
    { a: add(mid, scale(top, 0.4)), b: n[2]!, style, ...dash },
  );
  return { lines, farDepth, capped };
}

/** The frustum style of a camera. */
export function frustumStyle(live: boolean, main = false): HelperStyle {
  return main ? 'cameraMain' : live ? 'cameraLive' : 'camera';
}

/** A camera's frustum lines (`frustumHelpers`). */
export function frustumLines(
  c2w: ArrayLike<number>,
  proj: ArrayLike<number>,
  live: boolean,
  main = false,
  eye: V3 | null = null,
): HelperLine[] {
  return frustumHelpers(c2w, proj, frustumStyle(live, main), { main, eye }).lines;
}

/**
 * C403: the ghost frustum of a behaviour-driven camera: its AUTHORED pose (`c2w`, scale stripped)
 * with the lens the frame carries, every line dashed in the ghost style; SV02h: same far cap.
 */
export function ghostFrustumHelpers(
  c2w: ArrayLike<number>,
  proj: ArrayLike<number>,
  eye: V3 | null = null,
): FrustumHelpers {
  return frustumHelpers(c2w, proj, 'ghost', { dashed: true, eye });
}

/**
 * SA04: the dashed ghost box of a script-driven mesh / SDF object at its authored pose: the 12
 * edges of the unit cube (-0.5..0.5) under `box` (gizmo-target.ts `boundsOf`).
 */
export function ghostBoxHelpers(box: Mat4): HelperLine[] {
  const c = (i: number): V3 =>
    xformPoint(box, [i & 1 ? 0.5 : -0.5, i & 2 ? 0.5 : -0.5, i & 4 ? 0.5 : -0.5]);
  const out: HelperLine[] = [];
  for (let i = 0; i < 8; i++)
    for (const bit of [1, 2, 4])
      if (!(i & bit)) out.push({ a: c(i), b: c(i | bit), style: 'ghost', dashed: true });
  return out;
}

/** The Scene view camera's position (perspective: the point every view ray starts from). */
export function viewEye(vc: ViewCamera): V3 | null {
  const [x, y, z, w] = xform4(vc.invViewProj, 0, 0, 1, 0);
  if (!(Math.abs(w) > 1e-12)) return null;
  const e: V3 = [x / w, y / w, z / w];
  return e.every(Number.isFinite) ? e : null;
}
