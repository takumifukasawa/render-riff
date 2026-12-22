/**
 * Render shaders of the free-particles lane: one point per particle, drawn straight from the
 * `freeParticles` lane's particle buffer (G2c: 80 B VFX particles, slot order) (no CPU readback), additive, colour from speed. Two view variants share
 * everything except the vertex transform (`FREE_VIEW_*` below):
 *
 * - `orbit`: the stage-1 view, a camera orbiting the origin at distance 3.5 (Params.time,
 *   Params.resolution); bind group 0 = particles, Params.
 * - `camera`: the stage-3 pass, world positions (offset + scale, T309i) through the shared Camera
 *   block (`cam.viewProj`) as pixel-sized quads (6 vertices per particle); bind group 0 =
 *   particles, Params, Camera, World.
 *
 * Entry points: `vs` / `fs`. The bind group shape of bindings 0 / 1 matches the compute side.
 */
import { CAMERA_WGSL, SRGB_WGSL } from '@render-riff/gpu-pass';
import { FREE_COLOR } from './world';

export type FreeView = 'orbit' | 'camera';

const COMMON = /* wgsl */ `
// G2c: the lane's 80 B particle (VFX_PARTICLE_FIELDS, codegen COMMON); the draw reads xyz only.
struct Particle {
  position: vec4<f32>,
  velocity: vec4<f32>,
  color: vec4<f32>,
  attrib: vec4<f32>,
  user: vec4<f32>,
}

struct Params {
  time: f32,
  deltaTime: f32,
  resolution: vec2<f32>,
  audioPacked: array<vec4<f32>, 2>,
  midiPacked: array<vec4<f32>, 4>,
  timelineTime: f32,
  timelineDeltaTime: f32,
}

@group(0) @binding(0) var<storage, read> particles: array<Particle>;
@group(0) @binding(1) var<uniform> params: Params;

struct VsOut {
  @builtin(position) position: vec4<f32>,
  @location(0) color: vec4<f32>,
}
`;

const ORBIT_VS = /* wgsl */ `
@vertex
fn vs(@builtin(vertex_index) index: u32) -> VsOut {
  let p = particles[index];
  // Slowly orbiting camera at distance 3.5 looking at the origin.
  let a = params.time * 0.15;
  let c = cos(a);
  let s = sin(a);
  let w = vec3<f32>(p.position.x * c - p.position.z * s, p.position.y, p.position.x * s + p.position.z * c);
  let depth = 3.5 - w.z;
  let aspect = max(params.resolution.x, 1.0) / max(params.resolution.y, 1.0);
  let focal = 1.8;
  var out: VsOut;
  // w = depth: behind the camera (depth <= 0) is clipped.
  out.position = vec4<f32>(w.x * focal / aspect, w.y * focal, depth * 0.5, depth);
  out.color = particleColor(p);
  return out;
}
`;

/** The unit quad of a point (6 vertices, edge 1), shared with the `OutputFreePoint` module. */
export const FREE_CORNERS_WGSL = /* wgsl */ `const CORNERS = array<vec2<f32>, 6>(
  vec2<f32>(-0.5, -0.5), vec2<f32>(0.5, -0.5), vec2<f32>(-0.5, 0.5),
  vec2<f32>(-0.5, 0.5), vec2<f32>(0.5, -0.5), vec2<f32>(0.5, 0.5),
);
`;

const CAMERA_VS = /* wgsl */ `
// Stage-3 world draw: world = offset + scale * position; each particle is a screen-space quad of
// \`pointSize\` pixels (point-list primitives are always 1 px), colour x opacity.
struct World {
  offsetScale: vec4<f32>,
  look: vec4<f32>, // x pointSize (px), y opacity
}

@group(0) @binding(2) var<uniform> cam: Camera;
@group(0) @binding(3) var<uniform> world: World;

${FREE_CORNERS_WGSL}
@vertex
fn vs(@builtin(vertex_index) vi: u32) -> VsOut {
  let p = particles[vi / 6u];
  let corner = CORNERS[vi % 6u];
  let wp = p.position.xyz * world.offsetScale.w + world.offsetScale.xyz;
  let clip = cam.viewProj * vec4<f32>(wp, 1.0);
  let res = max(cam.nearFarSize.zw, vec2<f32>(1.0, 1.0));
  var out: VsOut;
  out.position = vec4<f32>(clip.xy + corner * (2.0 * world.look.x) / res * clip.w, clip.z, clip.w);
  let c = particleColor(p);
  out.color = vec4<f32>(c.rgb * world.look.y, c.a);
  return out;
}
`;

/** An sRGB colour as a WGSL f32 vector (`1` -> `1.0`). */
const vec3Wgsl = (c: readonly number[]): string =>
  `vec3<f32>(${c.map((v) => (Number.isInteger(v) ? v.toFixed(1) : String(v))).join(', ')})`;

// The tint pair is sRGB-authored (linearised); 0.08 is the additive weight per particle, applied in
// linear (T405): the dominant channel saturates at the same overlap count (12.5) as before.
const COLOR_FS = /* wgsl */ `
${SRGB_WGSL}
fn particleColor(p: Particle) -> vec4<f32> {
  let speed = clamp(length(p.velocity.xyz) * ${FREE_COLOR.speedScale}, 0.0, 1.0);
  let rgb = mix(srgbToLinear(${vec3Wgsl(FREE_COLOR.slowSrgb)}), srgbToLinear(${vec3Wgsl(FREE_COLOR.fastSrgb)}), speed);
  return vec4<f32>(rgb * ${FREE_COLOR.weight}, 1.0);
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4<f32> {
  return in.color;
}
`;

/** The render WGSL for a view variant (the stage-1 default is `orbit`). */
export function freeRenderWgsl(view: FreeView): string {
  return view === 'orbit'
    ? COMMON + COLOR_FS + ORBIT_VS
    : CAMERA_WGSL + COMMON + COLOR_FS + CAMERA_VS;
}
