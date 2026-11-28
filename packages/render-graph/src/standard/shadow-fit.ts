/**
 * Directional shadow map fitting (T415, decision 0011 #19 / 4b log: one directional map first,
 * CSM later behind the same provider interface). Pure math, no GPU; own code (decision 0012:
 * the technique is the textbook "stable" fit, written from the published descriptions, not
 * ported). Column-major 4x4 matrices (WebGPU / WGSL `mat4x4f` layout), clip depth 0..1.
 *
 * Fit (`fitDirectionalShadow`):
 * 1. the 8 world corners of the game camera's frustum slice [near, min(distance, far)]
 *    (`frustumCorners`, any projection incl. off-centre crops);
 * 2. their bounding sphere (centroid + max corner distance, radius rounded UP to 1/64 m): the
 *    radius depends only on the frustum's shape, so turning the camera never resizes the map;
 * 3. when every caster has known bounds (`casters`, scene meshes) and their bounding sphere is
 *    smaller, that sphere is used instead (a small scene gets the whole map);
 * 4. light space: a fixed orthonormal basis from the light direction alone (x = right, y = up,
 *    z = depth along the light's travel), the sphere centre snapped to whole shadow texels on
 *    all three axes (`texel = 2 r / resolution`), so a camera move only ever shifts the map by
 *    whole texels: no shimmer;
 * 5. ortho box x, y = centre +- r; depth = [centre - r - pull, centre + r], where `pull` reaches
 *    back toward the light to keep casters outside the sphere: the casters' own extent along
 *    the light when known, else `UNBOUNDED_PULL` x r (GPU particles: bounds unknown).
 *
 * CPU shadow reference (`shadowedByBoxes`, `shadowMaskIoU`): the e2e A4 compares the GPU mask
 * against these (ray toward the light vs oriented boxes; IoU with a border band excluded).
 */

import type { Vec3 } from './brdf';

/** Column-major 4x4. */
export type Mat4Like = ArrayLike<number>;
export type Aabb = { min: Vec3; max: Vec3 };

export const SHADOW_RESOLUTIONS = ['1024', '2048', '4096'] as const;
export type ShadowResolution = (typeof SHADOW_RESOLUTIONS)[number];

/** Radius quantum (m): the frustum sphere is rounded up to this, against float noise. */
export const RADIUS_QUANTUM = 1 / 64;
/** Depth reach toward the light (x radius) when the casters' bounds are unknown. */
export const UNBOUNDED_PULL = 4;

export type ShadowFitInput = {
  /** Unit (or not) vector from a surface TO the light (world). */
  toLight: Vec3;
  /** Game camera viewProj + proj (column-major, clip depth 0..1). */
  viewProj: Mat4Like;
  proj: Mat4Like;
  near: number;
  /** Shadow distance from the camera (m): the far end of the fitted slice. */
  distance: number;
  /** Map size in texels (square). */
  resolution: number;
  /** World bounds of every caster, null = no bounded caster. */
  casters?: Aabb | null;
  /** Some caster has no known bounds (GPU particles): keep the frustum fit. */
  unbounded?: boolean;
};

export type ShadowFit = {
  /** World -> shadow clip (x, y in -1..1, depth 0..1). */
  viewProj: Float64Array;
  /** World -> light space (rotation only: x right, y up, z along the light's travel). */
  view: Float64Array;
  /** Light space -> clip (the ortho box). */
  proj: Float64Array;
  /** World size of one shadow texel (m). */
  texelWorld: number;
  /** Depth range of the ortho box (m): clip depth 1 = this many metres. */
  depthRange: number;
  /** Fitted sphere (world centre after snapping, radius). */
  center: [number, number, number];
  radius: number;
  /** Which fit won. */
  source: 'frustum' | 'casters';
};

const sub = (a: Vec3, b: Vec3): [number, number, number] => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): [number, number, number] => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const normalize = (a: Vec3): [number, number, number] => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** a x b (column-major). */
export function mulMat4(a: Mat4Like, b: Mat4Like): Float64Array {
  const o = new Float64Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r]! * b[c * 4 + k]!;
      o[c * 4 + r] = s;
    }
  return o;
}

/** m x (p, 1) with the divide by w. */
export function transformPoint4(m: Mat4Like, p: Vec3): [number, number, number] {
  const x = m[0]! * p[0] + m[4]! * p[1] + m[8]! * p[2] + m[12]!;
  const y = m[1]! * p[0] + m[5]! * p[1] + m[9]! * p[2] + m[13]!;
  const z = m[2]! * p[0] + m[6]! * p[1] + m[10]! * p[2] + m[14]!;
  const w = m[3]! * p[0] + m[7]! * p[1] + m[11]! * p[2] + m[15]!;
  return [x / w, y / w, z / w];
}

/** General 4x4 inverse (column-major, Gauss-Jordan with partial pivoting); singular = zeros. */
export function invertMat4(m: Mat4Like): Float64Array {
  // row-major augmented rows [A | I]
  const a: number[][] = [0, 1, 2, 3].map((r) => [
    ...[0, 1, 2, 3].map((c) => m[c * 4 + r]!),
    ...[0, 1, 2, 3].map((c) => (c === r ? 1 : 0)),
  ]);
  for (let c = 0; c < 4; c++) {
    let p = c;
    for (let r = c + 1; r < 4; r++) if (Math.abs(a[r]![c]!) > Math.abs(a[p]![c]!)) p = r;
    if (Math.abs(a[p]![c]!) < 1e-300) return new Float64Array(16);
    [a[c], a[p]] = [a[p]!, a[c]!];
    const row = a[c]!;
    const k = row[c]!;
    for (let j = 0; j < 8; j++) row[j]! /= k;
    for (let r = 0; r < 4; r++) {
      if (r === c) continue;
      const f = a[r]![c]!;
      if (f !== 0) for (let j = 0; j < 8; j++) a[r]![j]! -= f * row[j]!;
    }
  }
  const out = new Float64Array(16);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) out[c * 4 + r] = a[r]![4 + c]!;
  return out;
}

/** Clip depth of view-space z = -d under `proj` (column-major, depth 0..1). */
function clipDepthAt(proj: Mat4Like, d: number): number {
  const z = proj[10]! * -d + proj[14]!;
  const w = proj[11]! * -d + proj[15]!;
  return z / w;
}

/** World corners of the camera frustum between view distances `near` and `far` (8 points). */
export function frustumCorners(
  viewProj: Mat4Like,
  proj: Mat4Like,
  near: number,
  far: number,
): [number, number, number][] {
  const inv = invertMat4(viewProj);
  const out: [number, number, number][] = [];
  for (const d of [near, far]) {
    const z = clipDepthAt(proj, d);
    for (const y of [-1, 1]) for (const x of [-1, 1]) out.push(transformPoint4(inv, [x, y, z]));
  }
  return out;
}

/** The light basis: x right, y up, z = the light's travel (from the light). Depends on L only. */
export function lightBasis(toLight: Vec3): { x: Vec3; y: Vec3; z: Vec3 } {
  const z = normalize([-toLight[0], -toLight[1], -toLight[2]]);
  const ref: Vec3 = Math.abs(z[1]) > 0.99 ? [1, 0, 0] : [0, 1, 0];
  const x = normalize(cross(ref, z));
  const y = cross(z, x);
  return { x, y, z };
}

const snap = (v: number, step: number) => Math.round(v / step) * step;

function sphereOfPoints(pts: readonly Vec3[]): { c: [number, number, number]; r: number } {
  const c: [number, number, number] = [0, 0, 0];
  for (const p of pts) for (let i = 0; i < 3; i++) c[i]! += p[i]! / pts.length;
  let r = 0;
  for (const p of pts) r = Math.max(r, Math.hypot(...sub(p, c)));
  return { c, r };
}

/** The 8 corners of `b`. */
export function aabbCorners(b: Aabb): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (const z of [b.min[2], b.max[2]])
    for (const y of [b.min[1], b.max[1]]) for (const x of [b.min[0], b.max[0]]) out.push([x, y, z]);
  return out;
}

export function fitDirectionalShadow(i: ShadowFitInput): ShadowFit {
  const res = Math.max(1, Math.floor(i.resolution));
  const basis = lightBasis(i.toLight);
  const far = Math.max(i.near + 1e-3, i.distance);
  const fr = sphereOfPoints(frustumCorners(i.viewProj, i.proj, i.near, far));
  let c = fr.c;
  let r = Math.ceil(fr.r / RADIUS_QUANTUM) * RADIUS_QUANTUM;
  let source: ShadowFit['source'] = 'frustum';
  const casters = i.casters ?? null;
  if (casters && !i.unbounded) {
    const cs = sphereOfPoints(aabbCorners(casters));
    const cr = Math.max(RADIUS_QUANTUM, Math.ceil(cs.r / RADIUS_QUANTUM) * RADIUS_QUANTUM);
    if (cr < r) {
      c = cs.c;
      r = cr;
      source = 'casters';
    }
  }
  const texel = (2 * r) / res;
  // light-space centre, snapped to whole texels on every axis
  const lc: [number, number, number] = [
    snap(dot(c, basis.x), texel),
    snap(dot(c, basis.y), texel),
    snap(dot(c, basis.z), texel),
  ];
  let zNear = lc[2] - r;
  const zFar = lc[2] + r;
  if (casters && !i.unbounded) {
    for (const p of aabbCorners(casters)) zNear = Math.min(zNear, dot(p, basis.z));
    zNear = Math.floor(zNear / texel) * texel - texel;
  } else {
    zNear = lc[2] - r - UNBOUNDED_PULL * r;
  }
  const depth = Math.max(zFar - zNear, 1e-3);
  // prettier-ignore
  const view = new Float64Array([
    basis.x[0], basis.y[0], basis.z[0], 0,
    basis.x[1], basis.y[1], basis.z[1], 0,
    basis.x[2], basis.y[2], basis.z[2], 0,
    0, 0, 0, 1,
  ]);
  // prettier-ignore
  const proj = new Float64Array([
    1 / r, 0, 0, 0,
    0, 1 / r, 0, 0,
    0, 0, 1 / depth, 0,
    -lc[0] / r, -lc[1] / r, -zNear / depth, 1,
  ]);
  const center: [number, number, number] = [0, 1, 2].map(
    (k) => basis.x[k]! * lc[0] + basis.y[k]! * lc[1] + basis.z[k]! * lc[2],
  ) as [number, number, number];
  return {
    viewProj: mulMat4(proj, view),
    view,
    proj,
    texelWorld: texel,
    depthRange: depth,
    center,
    radius: r,
    source,
  };
}

// --- CPU shadow reference (A4) -------------------------------------------------------------------

/**
 * Does the ray `origin + t dir` (t > tMin) hit the box `world` x [-0.5, 0.5]^3 (an oriented box:
 * a unit-cube mesh instance's world matrix)? Slab test in the box's local space.
 */
export function rayHitsBox(origin: Vec3, dir: Vec3, world: Mat4Like, tMin = 1e-4): boolean {
  const inv = invertMat4(world);
  const o = transformPoint4(inv, origin);
  // direction: linear part only
  const d: [number, number, number] = [
    inv[0]! * dir[0] + inv[4]! * dir[1] + inv[8]! * dir[2],
    inv[1]! * dir[0] + inv[5]! * dir[1] + inv[9]! * dir[2],
    inv[2]! * dir[0] + inv[6]! * dir[1] + inv[10]! * dir[2],
  ];
  let t0 = tMin;
  let t1 = Infinity;
  for (let k = 0; k < 3; k++) {
    if (Math.abs(d[k]!) < 1e-12) {
      if (o[k]! < -0.5 || o[k]! > 0.5) return false;
      continue;
    }
    let a = (-0.5 - o[k]!) / d[k]!;
    let b = (0.5 - o[k]!) / d[k]!;
    if (a > b) [a, b] = [b, a];
    t0 = Math.max(t0, a);
    t1 = Math.min(t1, b);
    if (t0 > t1) return false;
  }
  return true;
}

/**
 * Is the surface point `p` (unit normal `n`) in the shadow of one of `boxes` for a directional
 * light toward `toLight`? A point facing away from the light (N.L <= `minNl`) is NOT counted:
 * it gets no direct light either way, so it is not part of a shadow mask. The ray starts `eps`
 * off the surface so the point's own box does not occlude it.
 */
export function shadowedByBoxes(
  p: Vec3,
  n: Vec3,
  toLight: Vec3,
  boxes: readonly Mat4Like[],
  eps = 1e-3,
  minNl = 0.02,
): boolean {
  const l = normalize(toLight);
  if (dot(n, l) <= minNl) return false;
  const o: Vec3 = [p[0] + n[0] * eps, p[1] + n[1] * eps, p[2] + n[2] * eps];
  return boxes.some((b) => rayHitsBox(o, l, b));
}

export type MaskIoU = {
  iou: number;
  /** Pixels compared (not excluded). */
  compared: number;
  /** In both / either mask (compared pixels only). */
  intersection: number;
  union: number;
  /** Mask sizes over the compared pixels. */
  a: number;
  b: number;
};

/**
 * IoU of two w x h masks (non-zero = in), excluding every pixel within `border` px of an edge of
 * the REFERENCE mask `ref` (its (2 border + 1)^2 neighbourhood is not uniform: PCF / rasterisation
 * blur lives there) and of the image edge, and pixels where `valid` is 0 (no surface).
 * Empty union = IoU 1.
 */
export function shadowMaskIoU(
  test: ArrayLike<number>,
  ref: ArrayLike<number>,
  w: number,
  h: number,
  border = 2,
  valid?: ArrayLike<number>,
): MaskIoU {
  let inter = 0;
  let union = 0;
  let compared = 0;
  let a = 0;
  let b = 0;
  for (let y = border; y < h - border; y++)
    for (let x = border; x < w - border; x++) {
      const i = y * w + x;
      if (valid && !valid[i]) continue;
      const r0 = ref[i] ? 1 : 0;
      let edge = false;
      for (let dy = -border; dy <= border && !edge; dy++)
        for (let dx = -border; dx <= border; dx++)
          if ((ref[(y + dy) * w + x + dx] ? 1 : 0) !== r0) {
            edge = true;
            break;
          }
      if (edge) continue;
      compared++;
      const t0 = test[i] ? 1 : 0;
      a += t0;
      b += r0;
      if (t0 && r0) inter++;
      if (t0 || r0) union++;
    }
  return { iou: union === 0 ? 1 : inter / union, compared, intersection: inter, union, a, b };
}
