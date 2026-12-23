/**
 * G5: a user post pass in WGSL, as the shader compiler's `fragmentPost` template will write it
 * (fragment-contract.ts: Frame at binding 0, the pass input at binding 5, `mix` = param 15, the
 * input's alpha kept). `body` computes `r: vec3f` from `c: vec3f` (the input), `uv` and `p(i)`.
 */
export const postWgsl = (body: string) => /* wgsl */ `
struct Frame {
  resolution: vec2f, time: f32, dt: f32,
  audio: array<vec4f, 2>, midi: array<vec4f, 4>, params: array<vec4f, 4>,
  timelineTime: f32, timelineDt: f32, sceneActive: vec2f,
};
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(5) var src: texture_2d<f32>;
fn p(i: u32) -> f32 { return frame.params[i / 4u][i % 4u]; }
@fragment fn main(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
  let texel = textureLoad(src, vec2i(pos.xy), 0);
  let c = texel.rgb;
  var r = c;
  ${body}
  return vec4f(mix(c, r, p(15u)), texel.a);
}
`;
