/**
 * Render shader of the stage-1 view of the free particles: one point per particle, drawn straight
 * from the `freeParticles` lane's particle buffer (G2c: 80 B VFX particles, slot order; no CPU
 * readback), additive, colour from speed. The camera orbits the origin at distance 3.5
 * (Params.time, Params.resolution). Entry points `vs` / `fs`; bind group 0 = particles, Params
 * (the shape of bindings 0 / 1 matches the compute side). Stage 3 draws the particles through the
 * effect's `OutputFreePoint` module, which shares the colour rule (`FREE_COLOR`) and the quad.
 */
import { SRGB_WGSL } from '@render-riff/gpu-pass';
import { FREE_COLOR } from './world';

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

/** The unit quad of a point (6 vertices, edge 1) of the `OutputFreePoint` module. */
export const FREE_CORNERS_WGSL = /* wgsl */ `const CORNERS = array<vec2<f32>, 6>(
  vec2<f32>(-0.5, -0.5), vec2<f32>(0.5, -0.5), vec2<f32>(-0.5, 0.5),
  vec2<f32>(-0.5, 0.5), vec2<f32>(0.5, -0.5), vec2<f32>(0.5, 0.5),
);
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

/** The render WGSL of the stage-1 view. */
export function freeRenderWgsl(): string {
  return COMMON + COLOR_FS + ORBIT_VS;
}
