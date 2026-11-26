// WGSL for the stage-3 camera check passes. All read the shared Camera block (camera/uniforms.ts).
import { CAMERA_WGSL } from '../camera/uniforms';

/** Capture RGB behind everything, fitted to the output; faded by firstPersonWeight. */
export const BACKGROUND_WGSL = /* wgsl */ `
${CAMERA_WGSL}
@group(0) @binding(0) var<uniform> cam: Camera;
@group(0) @binding(1) var rgbTex: texture_2d<f32>;
@group(0) @binding(2) var rgbSampler: sampler;

@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(p[i], 0.0, 1.0);
}

@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let size = cam.nearFarSize.zw;
  let ndc = vec2f(pos.x / size.x * 2.0 - 1.0, 1.0 - pos.y / size.y * 2.0);
  let d = (ndc - cam.fit.zw) / cam.fit.xy;
  let inside = all(abs(d) <= vec2f(1.0));
  let uv = vec2f(d.x * 0.5 + 0.5, 0.5 - d.y * 0.5);
  let s = vec2f(dot(cam.uvRow0.xyz, vec3f(uv, 1.0)), dot(cam.uvRow1.xyz, vec3f(uv, 1.0)));
  let c = textureSampleLevel(rgbTex, rgbSampler, s, 0.0).rgb;
  let w = cam.misc.x * cam.misc.z;
  return vec4f(select(vec3f(0.0), c * w, inside), 1.0);
}
`;

/** World-space line list: pos.xyz + rgba per vertex. */
export const LINES_WGSL = /* wgsl */ `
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
  return vec4f(i.color.rgb * i.color.a, i.color.a);
}
`;

/**
 * Test pattern: depth unprojected on a grid of uvs with the capture camera (Rcam4 math), drawn as
 * small screen-space squares. Person-mask points magenta, others cyan. In the phone view each point
 * must sit on the RGB pixel it was measured at.
 */
export const POINTS_WGSL = /* wgsl */ `
${CAMERA_WGSL}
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
  return vec4f(i.color.rgb * i.color.a, i.color.a);
}
`;
