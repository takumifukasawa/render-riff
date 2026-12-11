/**
 * WGSL of the field kernels and debug views.
 *
 * - BUILTIN_UPDATE_WGSL: the `fieldUpdate` template's `main` + DEFAULT_FIELD_UPDATE written in
 *   WGSL (same bindings as the compiled template: 0 src, 1 dst, 2 Params). Runs until the live
 *   GLSL compile delivers (or forever without a compiler); step-cpu.ts mirrors it.
 * - DEPTH_SPLAT_WGSL: one thread per depth sample (gridCols x gridRows uvs over the capture),
 *   the VFX `SpawnFromDepth` filter + Rcam4 unprojection, guarded atomicAdd into the cell.
 * - DEBUG_WGSL: slice heatmap (one quad across the box) and wire boxes for dense cells
 *   (line-list, 24 vertices per cell instance, cells below the threshold are clipped away).
 */
import { CAMERA_WGSL, SRGB_WGSL } from '@render-riff/gpu-pass';
import {
  FIELD_FIXED_SCALE,
  FIELD_MAX_ADD,
  FIELD_MAX_DENSITY,
  FIELD_MAX_FIXED,
} from './fixed-point';
import { FIELD_GRID_WGSL } from './layout';

/** The editable fragment's default (GLSL, the `fieldUpdate` template). */
export const DEFAULT_FIELD_UPDATE = `// Field update: return the new density of one cell (runs once per cell per frame).
// Visible: time, deltaTime, timelineTime, timelineDeltaTime (main director; = time / deltaTime
// without one), decay, diffusion (field params, 1/s), cellSize, uvec3 cell, midi[16].
float fieldUpdate(float density, float neighborMean, vec3 position, float time) {
    float d = mix(density, neighborMean, 1.0 - exp(-diffusion * deltaTime));
    return d * exp(-decay * deltaTime);
}
`;

const f = (n: number) => n.toFixed(1);

export const BUILTIN_UPDATE_WGSL = /* wgsl */ `
struct Params {
  originCell: vec4f, dims: vec4u, time: f32, deltaTime: f32, decay: f32, diffusion: f32,
  midiPacked: array<vec4f, 4>,
  timelineTime: f32, timelineDeltaTime: f32,
};
@group(0) @binding(0) var<storage, read_write> src: array<u32>;
@group(0) @binding(1) var<storage, read_write> dst: array<u32>;
@group(0) @binding(2) var<uniform> P: Params;
fn dec(v: u32) -> f32 { return f32(v) / ${f(FIELD_FIXED_SCALE)}; }
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= P.dims.w) { return; }
  let x = i % P.dims.x;
  let y = (i / P.dims.x) % P.dims.y;
  let z = i / (P.dims.x * P.dims.y);
  let sy = P.dims.x;
  let sz = P.dims.x * P.dims.y;
  var sum = 0.0;
  var n = 0.0;
  if (x > 0u) { sum += dec(src[i - 1u]); n += 1.0; }
  if (x + 1u < P.dims.x) { sum += dec(src[i + 1u]); n += 1.0; }
  if (y > 0u) { sum += dec(src[i - sy]); n += 1.0; }
  if (y + 1u < P.dims.y) { sum += dec(src[i + sy]); n += 1.0; }
  if (z > 0u) { sum += dec(src[i - sz]); n += 1.0; }
  if (z + 1u < P.dims.z) { sum += dec(src[i + sz]); n += 1.0; }
  let c = dec(src[i]);
  let mean = select(c, sum / n, n > 0.0);
  var d = mix(c, mean, 1.0 - exp(-P.diffusion * P.deltaTime)) * exp(-P.decay * P.deltaTime);
  d = select(0.0, min(d, ${f(FIELD_MAX_DENSITY)}), d > 0.0);
  dst[i] = u32(d * ${f(FIELD_FIXED_SCALE)} + 0.5);
}
`;

/** Helpers every field reader / writer kernel shares (paste after FIELD_GRID_WGSL + bindings). */
export const FIELD_HELPERS_WGSL = /* wgsl */ `
// World point -> cell index, -1 outside the box (grid.ts worldToIndex).
fn fieldCellOf(g: FieldGrid, p: vec3f) -> i32 {
  let c = floor((p - g.originCell.xyz) * g.info.y);
  let d = vec3f(g.dims.xyz);
  if (any(c < vec3f(0.0)) || any(c >= d)) { return -1; }
  let u = vec3u(c);
  return i32(u.x + g.dims.x * (u.y + g.dims.y * u.z));
}
// Splat weight -> stored add (fixed-point.ts encodeAdd).
fn fieldEncodeAdd(w: f32) -> u32 {
  return u32(min(max(w, 0.0) * ${f(FIELD_FIXED_SCALE)}, ${f(FIELD_MAX_ADD)}) + 0.5);
}
const FIELD_MAX_FIXED: u32 = ${FIELD_MAX_FIXED}u;
`;

export const DEPTH_SPLAT_WGSL = /* wgsl */ `
${CAMERA_WGSL}
${FIELD_GRID_WGSL}
struct Splat { cols: u32, rows: u32, minConf: u32, flags: u32, add: u32, r0: u32, r1: u32, r2: u32 };
@group(0) @binding(0) var<uniform> cam: Camera;
@group(0) @binding(1) var<uniform> grid: FieldGrid;
@group(0) @binding(2) var<storage, read_write> density: array<atomic<u32>>;
@group(0) @binding(3) var<uniform> splat: Splat;
@group(0) @binding(4) var depthTex: texture_2d<f32>;
@group(0) @binding(5) var confTex: texture_2d<f32>;
@group(0) @binding(6) var maskTex: texture_2d<f32>;
${FIELD_HELPERS_WGSL}
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let n = splat.cols * splat.rows;
  if (gid.x >= n || grid.info.x < 0.5 || cam.misc.z < 0.5) { return; }
  let uv = (vec2f(f32(gid.x % splat.cols), f32(gid.x / splat.cols)) + 0.5)
    / vec2f(f32(splat.cols), f32(splat.rows));
  let dDims = vec2f(textureDimensions(depthTex));
  let d = textureLoad(depthTex, vec2i(clamp(uv * dDims, vec2f(0.0), dDims - 1.0)), 0).r;
  if (!(d > 0.0 && d < 1.0e9)) { return; }
  let cDims = vec2f(textureDimensions(confTex));
  let conf = u32(round(textureLoad(confTex, vec2i(clamp(uv * cDims, vec2f(0.0), cDims - 1.0)), 0).r * 255.0));
  if (conf < splat.minConf) { return; }
  let mDims = vec2f(textureDimensions(maskTex));
  let person = textureLoad(maskTex, vec2i(clamp(uv * mDims, vec2f(0.0), mDims - 1.0)), 0).r > 0.5;
  if (!select((splat.flags & 2u) != 0u, (splat.flags & 1u) != 0u, person)) { return; }
  // Rcam4 unprojection, same as SpawnFromDepth / the stage-3 view.
  let s = (uv - 0.5) * 2.0;
  let p = s * cam.captureInvProj.xy + cam.captureInvProj.zw;
  let world = cam.captureCameraToWorld * vec4f(p * d, -d, 1.0);
  let c = fieldCellOf(grid, world.xyz);
  if (c < 0) { return; }
  // Saturating add (fixed-point.ts): atomicAdd returns the value BEFORE the add; a cell that was
  // already above the clamp gets its add undone, so a racing swarm cannot push it towards a wrap.
  let old = atomicAdd(&density[u32(c)], splat.add);
  if (old > FIELD_MAX_FIXED) { atomicSub(&density[u32(c)], splat.add); }
}
`;

export const DEBUG_WGSL = /* wgsl */ `
${CAMERA_WGSL}
${SRGB_WGSL}
${FIELD_GRID_WGSL}
struct Debug { axis: u32, mode: u32, r0: u32, r1: u32, position: f32, threshold: f32, range: f32, opacity: f32 };
@group(0) @binding(0) var<uniform> cam: Camera;
@group(0) @binding(1) var<uniform> grid: FieldGrid;
@group(0) @binding(2) var<storage, read> density: array<u32>;
@group(0) @binding(3) var<uniform> dbg: Debug;
fn heat(t: f32) -> vec3f {
  let x = clamp(t, 0.0, 1.0);
  return clamp(vec3f(x * 3.0 - 0.6, x * 3.0 - 1.5, select(x * 4.0, 2.0 - x * 4.0, x > 0.25) + max(0.0, x * 3.0 - 2.0)), vec3f(0.0), vec3f(1.0));
}
fn densityAt(c: vec3u) -> f32 {
  return f32(density[c.x + grid.dims.x * (c.y + grid.dims.y * c.z)]) / grid.info.z;
}
struct VOut { @builtin(position) pos: vec4f, @location(0) world: vec3f, @location(1) color: vec4f };
fn sliceAxes() -> mat3x3f {
  // columns: u axis, v axis, normal
  if (dbg.axis == 0u) { return mat3x3f(vec3f(0.0, 0.0, 1.0), vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0)); }
  if (dbg.axis == 1u) { return mat3x3f(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 0.0, 1.0), vec3f(0.0, 1.0, 0.0)); }
  return mat3x3f(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
}
@vertex fn vsSlice(@builtin(vertex_index) vi: u32) -> VOut {
  var q = array<vec2f, 6>(vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(1.0, 1.0),
                          vec2f(0.0, 0.0), vec2f(1.0, 1.0), vec2f(0.0, 1.0));
  let a = sliceAxes();
  let size = vec3f(grid.dims.xyz) * grid.originCell.w;
  let local = a[0] * q[vi].x + a[1] * q[vi].y + a[2] * clamp(dbg.position, 0.0, 1.0);
  let w = grid.originCell.xyz + local * size;
  var o: VOut;
  o.pos = cam.viewProj * vec4f(w, 1.0);
  o.world = w;
  o.color = vec4f(0.0);
  return o;
}
@fragment fn fsSlice(i: VOut) -> @location(0) vec4f {
  let d3 = vec3f(grid.dims.xyz);
  let c = clamp(floor((i.world - grid.originCell.xyz) * grid.info.y), vec3f(0.0), d3 - 1.0);
  let v = densityAt(vec3u(c)) / max(dbg.range, 1e-6);
  // faint floor so the plane itself is visible, cell edges drawn darker
  let f = fract((i.world - grid.originCell.xyz) * grid.info.y);
  let a = sliceAxes();
  let fe = vec2f(dot(f, a[0]), dot(f, a[1]));
  let edge = select(0.0, 0.35, any(fe < vec2f(0.04)) || any(fe > vec2f(0.96)));
  let alpha = dbg.opacity * clamp(0.06 + edge * 0.2 + sqrt(clamp(v, 0.0, 1.0)), 0.0, 1.0);
  // heat colours are sRGB-authored: linear for the scene, <= 1 (overlay, decision 0011 #14)
  let rgb = srgbToLinear(min(heat(v) + vec3f(0.08), vec3f(1.0)));
  return vec4f(rgb * alpha, alpha);
}
@vertex fn vsBoxes(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VOut {
  // 12 edges of a unit cube as 24 line-list vertices (corner bit index: x=1, y=2, z=4)
  var e = array<u32, 24>(0u,1u, 2u,3u, 4u,5u, 6u,7u, 0u,2u, 1u,3u, 4u,6u, 5u,7u, 0u,4u, 1u,5u, 2u,6u, 3u,7u);
  let k = e[vi];
  let corner = vec3f(f32(k & 1u), f32((k >> 1u) & 1u), f32((k >> 2u) & 1u));
  let cx = ii % grid.dims.x;
  let cy = (ii / grid.dims.x) % grid.dims.y;
  let cz = ii / (grid.dims.x * grid.dims.y);
  let d = f32(density[ii]) / grid.info.z;
  var o: VOut;
  o.world = vec3f(0.0);
  if (d <= dbg.threshold) {
    o.pos = vec4f(0.0, 0.0, 2.0, 1.0); // outside the clip volume: dropped
    o.color = vec4f(0.0);
    return o;
  }
  let cs = grid.originCell.w;
  let w = grid.originCell.xyz + (vec3f(f32(cx), f32(cy), f32(cz)) + 0.05 + corner * 0.9) * cs;
  o.pos = cam.viewProj * vec4f(w, 1.0);
  o.color = vec4f(heat(d / max(dbg.range, 1e-6)) * 0.8 + 0.2, 1.0);
  return o;
}
@fragment fn fsBoxes(i: VOut) -> @location(0) vec4f {
  return vec4f(srgbToLinear(i.color.rgb) * 0.9, 0.9);
}
`;
