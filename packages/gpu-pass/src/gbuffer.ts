/**
 * The G-buffer contract (T414, decision 0011 #19 hybrid deferred; layout measured at 1080p and
 * recorded in the 0011 addendum). Every opaque writer (scene meshes, the capture background,
 * later SDF objects and lit VFX lanes) writes these four colour targets + depth in one render
 * pass; the full-screen deferred lighting reads them and ADDS the lit result into `scene`.
 *
 * | location | graph resource      | format           | contents                                   |
 * |----------|---------------------|------------------|--------------------------------------------|
 * | 0        | `scene`             | rgba16float      | emissive / unlit colour (scene-linear)     |
 * | 1        | `gbuffer.albedo`    | rgba8unorm-srgb  | rgb base colour (linear in, sRGB stored), a = shading id / 255 |
 * | 2        | `gbuffer.normal`    | rgba16float      | xy oct-encoded world normal, z roughness, w metallic |
 * | 3        | `gbuffer.velocity`  | rg16float        | screen-uv motion: uv(now) - uv(previous frame) |
 *
 * Shading ids: 0 = unlit (the clear value: the camera background, forward-shaded CG; lighting
 * leaves the pixel alone), 1 = lit (PBR-lite). A forward pass that writes `scene` AFTER the
 * G-buffer writers must also write the unlit id (it would otherwise be lit with the material
 * underneath); `GBUFFER_WGSL` `gbufferUnlit` builds that output.
 * Plain data + functions; WGSL only (no GPU objects here).
 */
import type { FrameTargets } from './pass';

export const GBUFFER_ALBEDO = 'gbuffer.albedo';
export const GBUFFER_NORMAL = 'gbuffer.normal';
export const GBUFFER_VELOCITY = 'gbuffer.velocity';

/** The G-buffer resources (locations 1..3), in location order. */
export const GBUFFER_NAMES = [GBUFFER_ALBEDO, GBUFFER_NORMAL, GBUFFER_VELOCITY] as const;

export const GBUFFER_FORMATS: Readonly<Record<(typeof GBUFFER_NAMES)[number], GPUTextureFormat>> = {
  [GBUFFER_ALBEDO]: 'rgba8unorm-srgb',
  [GBUFFER_NORMAL]: 'rgba16float',
  [GBUFFER_VELOCITY]: 'rg16float',
};

/** Colour-attachment bytes per pixel beyond `scene` (+ depth). */
export const GBUFFER_BYTES_PER_PIXEL = 16;

export const SHADING_UNLIT = 0;
export const SHADING_LIT = 1;

/** The G-buffer views of one view this frame (FrameTargets.gbuffer). */
export interface GBufferTargets {
  albedo: GPUTextureView;
  normal: GPUTextureView;
  velocity: GPUTextureView;
}

/** The colour target states of a G-buffer writer pipeline: `scene` + the three, in location order. */
export function gbufferColorTargets(sceneFormat: GPUTextureFormat): GPUColorTargetState[] {
  return [{ format: sceneFormat }, ...GBUFFER_NAMES.map((n) => ({ format: GBUFFER_FORMATS[n] }))];
}

/**
 * A render pass over `scene` + the G-buffer + depth, every target loaded and stored (the host
 * clears them). Throws when the host gave no G-buffer (a writer must not silently drop it).
 */
export function beginGBufferPass(
  encoder: GPUCommandEncoder,
  t: FrameTargets,
  label: string,
): GPURenderPassEncoder {
  const g = t.gbuffer;
  if (!g) throw new Error(`${label}: the host gave no G-buffer targets`);
  const load = (view: GPUTextureView): GPURenderPassColorAttachment => ({
    view,
    loadOp: 'load',
    storeOp: 'store',
  });
  return encoder.beginRenderPass({
    label,
    colorAttachments: [load(t.color), load(g.albedo), load(g.normal), load(g.velocity)],
    depthStencilAttachment: { view: t.depth, depthLoadOp: 'load', depthStoreOp: 'store' },
  });
}

/**
 * Encode / decode helpers (WGSL). `gbufferLit(...)` / `gbufferUnlit(color)` build the fragment
 * output; `gbufferVelocity(clip, prevClip)` turns two clip positions into uv motion. The decode
 * side (`gbOctDecode`) is used by the lighting pass. CPU mirror: `octEncode` / `octDecode`.
 */
export const GBUFFER_WGSL = /* wgsl */ `
const SHADING_UNLIT: f32 = 0.0;
const SHADING_LIT: f32 = 1.0;

struct GBufferOut {
  @location(0) scene: vec4f,
  @location(1) albedo: vec4f,
  @location(2) normal: vec4f,
  @location(3) velocity: vec2f,
};

fn gbSignNotZero(v: vec2f) -> vec2f {
  return vec2f(select(-1.0, 1.0, v.x >= 0.0), select(-1.0, 1.0, v.y >= 0.0));
}
// Octahedral normal encoding (Cigolle et al., "A Survey of Efficient Representations for
// Independent Unit Vectors", JCGT 2014; written from the paper;
// ref: https://jcgt.org/published/0003/02/01/).
fn gbOctEncode(n: vec3f) -> vec2f {
  let p = n.xy / (abs(n.x) + abs(n.y) + abs(n.z));
  return select(p, (1.0 - abs(p.yx)) * gbSignNotZero(p), n.z < 0.0);
}
fn gbOctDecode(e: vec2f) -> vec3f {
  var n = vec3f(e.xy, 1.0 - abs(e.x) - abs(e.y));
  if (n.z < 0.0) {
    let xy = (1.0 - abs(n.yx)) * gbSignNotZero(n.xy);
    n = vec3f(xy, n.z);
  }
  return normalize(n);
}
fn gbufferVelocity(clip: vec4f, prevClip: vec4f) -> vec2f {
  let a = clip.xy / clip.w;
  let b = prevClip.xy / prevClip.w;
  return (a - b) * vec2f(0.5, -0.5);
}
fn gbufferLit(albedo: vec3f, n: vec3f, roughness: f32, metallic: f32, emissive: vec3f, velocity: vec2f) -> GBufferOut {
  var o: GBufferOut;
  o.scene = vec4f(emissive, 1.0);
  o.albedo = vec4f(clamp(albedo, vec3f(0.0), vec3f(1.0)), SHADING_LIT / 255.0);
  o.normal = vec4f(gbOctEncode(normalize(n)), clamp(roughness, 0.0, 1.0), clamp(metallic, 0.0, 1.0));
  o.velocity = velocity;
  return o;
}
fn gbufferUnlit(color: vec3f) -> GBufferOut {
  var o: GBufferOut;
  o.scene = vec4f(color, 1.0);
  o.albedo = vec4f(0.0, 0.0, 0.0, SHADING_UNLIT / 255.0);
  o.normal = vec4f(0.0, 0.0, 1.0, 0.0);
  o.velocity = vec2f(0.0);
  return o;
}
fn gbShadingId(albedoA: f32) -> u32 {
  return u32(round(albedoA * 255.0));
}
`;

const signNotZero = (v: number) => (v >= 0 ? 1 : -1);

/** CPU mirror of `gbOctEncode` (tests, debug-tap decoding). */
export function octEncode(n: readonly [number, number, number]): [number, number] {
  const l = Math.abs(n[0]) + Math.abs(n[1]) + Math.abs(n[2]);
  const px = n[0] / l;
  const py = n[1] / l;
  if (n[2] >= 0) return [px, py];
  return [(1 - Math.abs(py)) * signNotZero(px), (1 - Math.abs(px)) * signNotZero(py)];
}

/** CPU mirror of `gbOctDecode`. */
export function octDecode(e: readonly [number, number]): [number, number, number] {
  let x = e[0];
  let y = e[1];
  const z = 1 - Math.abs(x) - Math.abs(y);
  if (z < 0) {
    const nx = (1 - Math.abs(y)) * signNotZero(x);
    const ny = (1 - Math.abs(x)) * signNotZero(y);
    x = nx;
    y = ny;
  }
  const l = Math.hypot(x, y, z);
  return [x / l, y / l, z / l];
}
