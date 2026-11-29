// WGSL for the stage-3 overlay passes (lines, depth test pattern). All read the shared Camera block
// (camera/uniforms.ts). The background pass and the M2 cube live in background/shaders.ts.
import { SRGB_WGSL } from '@render-riff/gpu-pass';
import { CAMERA_WGSL } from '../camera/uniforms';

/**
 * World-space line list: pos.xyz + rgba per vertex. Vertex colours are sRGB-authored (geometry.ts):
 * linearised in the fragment shader; overlay values stay <= 1 (decision 0011 #14).
 */
export const LINES_WGSL = /* wgsl */ `
${CAMERA_WGSL}
${SRGB_WGSL}
@group(0) @binding(0) var<uniform> cam: Camera;

struct Out { @builtin(position) pos: vec4f, @location(0) color: vec4f };

@vertex fn vs(@location(0) p: vec3f, @location(1) color: vec4f) -> Out {
  var o: Out;
  o.pos = cam.viewProj * vec4f(p, 1.0);
  o.color = color;
  return o;
}

@fragment fn fs(i: Out) -> @location(0) vec4f {
  return vec4f(srgbToLinear(clamp(i.color.rgb, vec3f(0.0), vec3f(1.0))) * i.color.a, i.color.a);
}
`;

/**
 * Test pattern: depth unprojected on a grid of uvs with the capture camera (Rcam4 math), drawn as
 * small screen-space squares. Person-mask points magenta, others cyan. In the phone view each point
 * must sit on the RGB pixel it was measured at.
 */
export const POINTS_WGSL = /* wgsl */ `
${CAMERA_WGSL}
${SRGB_WGSL}
struct Grid { cols: u32, rows: u32, pointPx: f32, alpha: f32 };
@group(0) @binding(0) var<uniform> cam: Camera;
@group(0) @binding(1) var depthTex: texture_2d<f32>;
@group(0) @binding(2) var maskTex: texture_2d<f32>;
@group(0) @binding(3) var<uniform> grid: Grid;

struct Out { @builtin(position) pos: vec4f, @location(0) color: vec4f };

@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> Out {
  var o: Out;
  let col = ii % grid.cols;
  let row = ii / grid.cols;
  let uv = (vec2f(f32(col), f32(row)) + 0.5) / vec2f(f32(grid.cols), f32(grid.rows));
  let dDims = vec2f(textureDimensions(depthTex));
  let dpx = vec2i(clamp(uv * dDims, vec2f(0.0), dDims - 1.0));
  let d = textureLoad(depthTex, dpx, 0).r;
  if (!(d > 0.0 && d < 1.0e9)) {
    o.pos = vec4f(2.0, 2.0, 2.0, 1.0); // outside clip
    o.color = vec4f(0.0);
    return o;
  }
  let s = (uv - 0.5) * 2.0;
  let p = s * cam.captureInvProj.xy + cam.captureInvProj.zw;
  let world = cam.captureCameraToWorld * vec4f(p * d, -d, 1.0);
  var clip = cam.viewProj * world;
  var corner = array<vec2f, 6>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0),
                               vec2f(-1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, 1.0));
  let px = grid.pointPx / cam.nearFarSize.zw;
  clip = vec4f(clip.xy + corner[vi] * px * clip.w, clip.zw);
  o.pos = clip;
  let mDims = vec2f(textureDimensions(maskTex));
  let mpx = vec2i(clamp(uv * mDims, vec2f(0.0), mDims - 1.0));
  let person = textureLoad(maskTex, mpx, 0).r > 0.5;
  o.color = select(vec4f(0.2, 0.9, 1.0, 0.55), vec4f(1.0, 0.2, 0.9, 0.95), person) * vec4f(1.0, 1.0, 1.0, grid.alpha);
  return o;
}

@fragment fn fs(i: Out) -> @location(0) vec4f {
  // sRGB-authored point colours -> linear
  return vec4f(srgbToLinear(i.color.rgb) * i.color.a, i.color.a);
}
`;

/**
 * The same world-space lines for a display-referred target (V401, queue `hud` after `encode`:
 * editor-only helpers in the scene view): vertex colours are sRGB-authored and the target is
 * already sRGB-encoded, so they are written as they are (premultiplied), no bloom / tonemap /
 * grade ever touches them.
 */
export const LINES_SRGB_WGSL = /* wgsl */ `
${CAMERA_WGSL}
@group(0) @binding(0) var<uniform> cam: Camera;

struct Out { @builtin(position) pos: vec4f, @location(0) color: vec4f };

@vertex fn vs(@location(0) p: vec3f, @location(1) color: vec4f) -> Out {
  var o: Out;
  o.pos = cam.viewProj * vec4f(p, 1.0);
  o.color = color;
  return o;
}

@fragment fn fs(i: Out) -> @location(0) vec4f {
  return vec4f(clamp(i.color.rgb, vec3f(0.0), vec3f(1.0)) * i.color.a, i.color.a);
}
`;
