/**
 * Render shaders of the free-particles lane: one point per particle, drawn straight from the
 * compute storage buffer (no CPU readback), additive, colour from speed. Two view variants share
 * everything except the vertex transform (`FREE_VIEW_*` below):
 *
 * - `orbit`: the stage-1 view, a camera orbiting the origin at distance 3.5 (Params.time,
 *   Params.resolution); bind group 0 = particles, Params.
 * - `camera`: the stage-3 pass, world positions through the shared Camera block (`cam.viewProj`);
 *   bind group 0 = particles, Params, Camera.
 *
 * Entry points: `vs` / `fs`. The bind group shape of bindings 0 / 1 matches the compute side.
 */
import { CAMERA_WGSL } from '@render-riff/gpu-pass';

export type FreeView = 'orbit' | 'camera';

const COMMON = /* wgsl */ `
struct Particle {
  position: vec4<f32>,
  velocity: vec4<f32>,
}

struct Params {
  time: f32,
  deltaTime: f32,
  resolution: vec2<f32>,
  audioPacked: array<vec4<f32>, 2>,
  midiPacked: array<vec4<f32>, 4>,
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

const CAMERA_VS = /* wgsl */ `
@group(0) @binding(2) var<uniform> cam: Camera;

@vertex
fn vs(@builtin(vertex_index) index: u32) -> VsOut {
  let p = particles[index];
  var out: VsOut;
  out.position = cam.viewProj * vec4<f32>(p.position.xyz, 1.0);
  out.color = particleColor(p);
  return out;
}
`;

const COLOR_FS = /* wgsl */ `
fn particleColor(p: Particle) -> vec4<f32> {
  let speed = clamp(length(p.velocity.xyz) * 0.6, 0.0, 1.0);
  let rgb = mix(vec3<f32>(0.15, 0.45, 1.0), vec3<f32>(1.0, 0.55, 0.2), speed);
  return vec4<f32>(rgb * 0.08, 1.0);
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
