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
 * SV02b: the anti-aliased line renderer (line-renderer.ts) for a display-referred target (queue
 * `hud` after `encode`). The quads arrive already expanded in clip space (the CPU did the camera
 * work), so there is no binding: the shader turns the across / along pixel coordinates (screen
 * linear: `@interpolate(linear)`) into coverage (edge, square caps, dash) and writes the
 * sRGB-authored colour premultiplied, as it is (the target is already sRGB-encoded).
 */
export const AA_LINES_WGSL = /* wgsl */ `
struct In {
  @location(0) clip: vec4f,
  @location(1) color: vec4f,
  // across px, along px, length px, half width px
  @location(2) shape: vec4f,
  // dash on px, dash period px (0 = solid), alpha scale (thin lines), unused
  @location(3) dash: vec4f,
};

struct Out {
  @builtin(position) pos: vec4f,
  @location(0) color: vec4f,
  @location(1) @interpolate(linear) shape: vec4f,
  @location(2) @interpolate(linear) dash: vec4f,
};

@vertex fn vs(i: In) -> Out {
  var o: Out;
  o.pos = i.clip;
  o.color = i.color;
  o.shape = i.shape;
  o.dash = i.dash;
  return o;
}

@fragment fn fs(i: Out) -> @location(0) vec4f {
  let hw = i.shape.w;
  // the edge: full inside the half width, a one-pixel ramp outside it
  var cov = clamp(hw + 0.5 - abs(i.shape.x), 0.0, 1.0);
  // square caps past each end, with the same ramp
  let outside = max(max(-i.shape.y, i.shape.y - i.shape.z), 0.0);
  cov = cov * clamp(hw + 0.5 - outside, 0.0, 1.0);
  let period = i.dash.y;
  if (period > 0.0) {
    let on = i.dash.x;
    let m = i.shape.y - period * floor(i.shape.y / period);
    let inside = select(-min(m - on, period - m), min(m, on - m), m < on);
    cov = cov * clamp(inside + 0.5, 0.0, 1.0);
  }
  let a = clamp(i.color.a, 0.0, 1.0) * cov * i.dash.z;
  if (a <= 0.0) {
    discard;
  }
  return vec4f(clamp(i.color.rgb, vec3f(0.0), vec3f(1.0)) * a, a);
}
`;

/**
 * SV02c: the engine-drawn actor icons (icon-billboard.ts): screen-aligned quads in clip space
 * (always on top, z 0) sampling the icon atlas. The atlas was rasterised by a 2D canvas in sRGB
 * and uploaded premultiplied, so its texels are written as they are (the target is already
 * sRGB-encoded; premultiplied blend).
 */
export const ICONS_WGSL = /* wgsl */ `
@group(0) @binding(0) var atlas: texture_2d<f32>;
@group(0) @binding(1) var atlasSampler: sampler;

struct Out {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
};

@vertex fn vs(@location(0) v: vec4f) -> Out {
  var o: Out;
  o.pos = vec4f(v.xy, 0.0, 1.0);
  o.uv = v.zw;
  return o;
}

@fragment fn fs(i: Out) -> @location(0) vec4f {
  let c = textureSample(atlas, atlasSampler, i.uv);
  if (c.a <= 0.0) {
    discard;
  }
  return c;
}
`;

/**
 * SV02d: the engine-drawn transform gizmo's triangles (gizmo-mesh.ts): clip position + sRGB colour
 * per vertex, unlit (written as they are into the display-referred layer), premultiplied.
 */
export const GIZMO_SOLID_WGSL = /* wgsl */ `
struct Out {
  @builtin(position) pos: vec4f,
  @location(0) color: vec4f,
};

@vertex fn vs(@location(0) clip: vec4f, @location(1) color: vec4f) -> Out {
  var o: Out;
  o.pos = clip;
  o.color = color;
  return o;
}

@fragment fn fs(i: Out) -> @location(0) vec4f {
  let a = clamp(i.color.a, 0.0, 1.0);
  return vec4f(clamp(i.color.rgb, vec3f(0.0), vec3f(1.0)) * a, a);
}
`;

/**
 * SV02d: the resolved gizmo layer (premultiplied, same size as the target) over the picture: one
 * full-screen triangle, a texel per pixel.
 */
export const GIZMO_COMPOSITE_WGSL = /* wgsl */ `
@group(0) @binding(0) var layer: texture_2d<f32>;

@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(p[i], 0.0, 1.0);
}

@fragment fn fs(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let c = textureLoad(layer, vec2i(at.xy), 0);
  if (c.a <= 0.0) {
    discard;
  }
  return c;
}
`;
