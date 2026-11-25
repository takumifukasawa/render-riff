// Fixed particle render shader (stage 1). Draws one point per particle straight
// from the compute storage buffer (no CPU readback). Same bind group shape as
// the compute side: binding 0 = particles (read-only here), binding 1 = Params.
// Entry points: vs / fs. Could go through Engine.applyRender() later.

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
  let speed = clamp(length(p.velocity.xyz) * 0.6, 0.0, 1.0);
  let rgb = mix(vec3<f32>(0.15, 0.45, 1.0), vec3<f32>(1.0, 0.55, 0.2), speed);
  out.color = vec4<f32>(rgb * 0.08, 1.0);
  return out;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4<f32> {
  return in.color;
}
