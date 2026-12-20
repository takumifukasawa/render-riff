// WGSL for the stage-3 background pass and the M2 occlusion cube. Both read the shared Camera block.
// The math mirrors depth.ts / stochastic.ts (tested there); keep them in step.
import { SRGB_WGSL } from '@render-riff/gpu-pass';
import { CAMERA_WGSL } from '../camera/uniforms';

/** Bit-exact mirror of stochastic.ts `pcgHash` / `hash01`. */
const HASH_WGSL = /* wgsl */ `
fn bgPcg(v: u32) -> u32 {
  let state = v * 747796405u + 2891336453u;
  let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}
fn bgHash01(p: vec2u, seed: u32) -> f32 {
  let h = bgPcg(p.x + bgPcg(p.y + bgPcg(seed)));
  return f32(h >> 8u) / 16777216.0;
}
`;

/** params.ts packBackgroundParams layout. */
const BG_PARAMS_WGSL = /* wgsl */ `
struct BgParams {
  frontFill: f32, backFill: f32, minConfidence: f32, depthMinWeight: f32,
  debug: u32, seed: u32, pad0: u32, pad1: u32,
};
`;

/**
 * Full-screen background: real colour (alpha = person mask) + projected LiDAR depth, drawn with
 * depth test LEqual + depth write after the opaque CG (see stage3-view.ts pass list).
 *
 * - uv: output NDC -> display NDC (inverse fit) -> display uv -> sensor uv (uvRow0/1); RGB, depth,
 *   mask and confidence are all in sensor orientation, so one uv indexes every map.
 * - depth: nearest texel (depth.ts nearestTexel); missing (0 / NaN / inf) or confidence below
 *   minConfidence -> FAR (1.0); otherwise z/w of the CURRENT projection at z_view = -d.
 *   Below depthMinWeight of firstPersonWeight everything is FAR (no misleading occlusion).
 * - opacity: stochastic, keep iff hash < mix(backFill, frontFill, mask) * firstPersonWeight.
 * - debug 1 depth: grey = near..5 m, red = missing (FAR). 2 occlusion: white = writes real depth
 *   (occludes CG behind it), magenta = person, dark red = FAR. Debug modes ignore the fills.
 */
export const BACKGROUND_WGSL = /* wgsl */ `
${CAMERA_WGSL}
${SRGB_WGSL}
${BG_PARAMS_WGSL}
${HASH_WGSL}
@group(0) @binding(0) var<uniform> cam: Camera;
@group(0) @binding(1) var rgbTex: texture_2d<f32>;
@group(0) @binding(2) var linearSampler: sampler;
@group(0) @binding(3) var depthTex: texture_2d<f32>;
@group(0) @binding(4) var maskTex: texture_2d<f32>;
@group(0) @binding(5) var confTex: texture_2d<f32>;
@group(0) @binding(6) var<uniform> bp: BgParams;

@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(p[i], 0.0, 1.0);
}

struct FsOut { @location(0) color: vec4f, @builtin(frag_depth) depth: f32 };

fn nearest(t: texture_2d<f32>, s: vec2f) -> f32 {
  let dims = vec2f(textureDimensions(t));
  let px = vec2i(clamp(floor(s * dims), vec2f(0.0), dims - 1.0));
  return textureLoad(t, px, 0).r;
}

fn usableDepth(d: f32, confidence: f32) -> bool {
  let finite = (bitcast<u32>(d) & 0x7f800000u) != 0x7f800000u; // NaN / inf
  return finite && d > 0.0 && confidence >= bp.minConfidence;
}

@fragment fn fs(@builtin(position) pos: vec4f) -> FsOut {
  let size = cam.nearFarSize.zw;
  let ndc = vec2f(pos.x / size.x * 2.0 - 1.0, 1.0 - pos.y / size.y * 2.0);
  let dn = (ndc - cam.fit.zw) / cam.fit.xy;
  if (any(abs(dn) > vec2f(1.0))) { discard; } // letterbox bars: nothing real there
  let uv = vec2f(dn.x * 0.5 + 0.5, 0.5 - dn.y * 0.5);
  let s = vec2f(dot(cam.uvRow0.xyz, vec3f(uv, 1.0)), dot(cam.uvRow1.xyz, vec3f(uv, 1.0)));

  let fpw = cam.misc.x * cam.misc.z;
  let mask = textureSampleLevel(maskTex, linearSampler, s, 0.0).r;
  var fill = mix(bp.backFill, bp.frontFill, mask);
  if (bp.debug == 1u || bp.debug == 2u) { fill = 1.0; }
  if (bgHash01(vec2u(pos.xy), bp.seed) >= fill * fpw) { discard; }

  let d = nearest(depthTex, s);
  let confidence = round(nearest(confTex, s) * 255.0);
  let usable = usableDepth(d, confidence);
  var z = 1.0;
  if (usable && fpw >= bp.depthMinWeight) {
    let zc = cam.proj[2].z * -d + cam.proj[3].z;
    let wc = cam.proj[2].w * -d + cam.proj[3].w;
    z = clamp(zc / wc, 0.0, 1.0);
  }

  // capture rgb is bound through an rgba8unorm-srgb view: already linear (T405)
  var c = textureSampleLevel(rgbTex, linearSampler, s, 0.0).rgb;
  // debug colours are sRGB-authored: linearised for the linear scene
  if (bp.debug == 1u) {
    c = srgbToLinear(select(vec3f(0.8, 0.05, 0.05), vec3f(1.0 - clamp(d / 5.0, 0.0, 1.0)), usable));
  } else if (bp.debug == 2u) {
    c = srgbToLinear(select(vec3f(0.25, 0.0, 0.0), select(vec3f(1.0), vec3f(1.0, 0.3, 0.9), mask > 0.5), z < 1.0));
  }
  var o: FsOut;
  o.color = vec4f(c, mask);
  o.depth = z;
  return o;
}
`;

/**
 * T414: the background as a G-buffer writer (decision 0011 #19 "background as unlit id"): the
 * same shader with the three G-buffer outputs (gpu-pass gbuffer.ts) set to the unlit values
 * (shading id 0, velocity 0), so where the real image wins the depth test the deferred lighting
 * leaves its colour alone. `scene` alpha keeps the person mask.
 */
function withGBuffer(wgsl: string): string {
  const out = 'struct FsOut { @location(0) color: vec4f, @builtin(frag_depth) depth: f32 };';
  const end = '  o.depth = z;\n';
  if (!wgsl.includes(out) || !wgsl.includes(end))
    throw new Error('background shader: G-buffer variant anchors not found');
  return wgsl
    .replace(
      out,
      'struct FsOut { @location(0) color: vec4f, @location(1) albedo: vec4f, @location(2) normal: vec4f, @location(3) velocity: vec2f, @builtin(frag_depth) depth: f32 };',
    )
    .replace(
      end,
      `${end}  o.albedo = vec4f(0.0);\n  o.normal = vec4f(0.0, 0.0, 1.0, 0.0);\n  o.velocity = vec2f(0.0);\n`,
    );
}

export const BACKGROUND_GBUFFER_WGSL = withGBuffer(BACKGROUND_WGSL);

/** M2 cube: opaque, Lambert + ambient with a fixed world light. `cube.color` is uploaded linear. */
export const CUBE_WGSL = /* wgsl */ `
${CAMERA_WGSL}
struct Cube { model: mat4x4f, color: vec4f };
@group(0) @binding(0) var<uniform> cam: Camera;
@group(0) @binding(1) var<uniform> cube: Cube;

struct Out { @builtin(position) pos: vec4f, @location(0) n: vec3f };

@vertex fn vs(@location(0) p: vec3f, @location(1) n: vec3f) -> Out {
  var o: Out;
  o.pos = cam.viewProj * (cube.model * vec4f(p, 1.0));
  o.n = (cube.model * vec4f(n, 0.0)).xyz;
  return o;
}

@fragment fn fs(i: Out) -> @location(0) vec4f {
  let l = normalize(vec3f(0.4, 0.8, 0.3));
  let k = 0.35 + 0.65 * max(dot(normalize(i.n), l), 0.0);
  return vec4f(cube.color.rgb * k, 1.0);
}
`;
