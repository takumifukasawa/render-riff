/**
 * Depth colormap on the shared WebGPU device: r32float texture upload + fullscreen-triangle
 * shader (textureLoad, no sampler: r32float is not filterable). The WGSL `turbo` mirrors
 * colormap.ts. Owns its own texture / uniform buffer / canvas context; `destroy()` releases them
 * (called when the view is hidden, so a hidden view holds no GPU resources).
 */
import { INVALID_DEPTH_RGB } from './colormap';
import { isSaneSection } from './limits';
import { IDENTITY_UV, type Affine2x3 } from '../../../../shared/orientation';

export const DEPTH_WGSL = /* wgsl */ `
// m0 / m1: rows of the output-UV -> sensor-UV 2x3 transform (orientation); (x, y, z) = (m_x, m_y, offset).
struct U { near: f32, far: f32, size: vec2<f32>, invalid: vec4<f32>, m0: vec4<f32>, m1: vec4<f32> };
@group(0) @binding(0) var depthTex: texture_2d<f32>;
@group(0) @binding(1) var<uniform> u: U;

@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
  var p = array<vec2<f32>, 3>(vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
  return vec4(p[i], 0.0, 1.0);
}

fn turbo(t0: f32) -> vec3<f32> {
  let x = clamp(t0, 0.0, 1.0);
  let x2 = x * x; let x3 = x2 * x; let x4 = x2 * x2; let x5 = x4 * x;
  let r = 0.13572138 + 4.6153926 * x - 42.66032258 * x2 + 132.13108234 * x3 - 152.94239396 * x4 + 59.28637943 * x5;
  let g = 0.09140261 + 2.19418839 * x + 4.84296658 * x2 - 14.18503333 * x3 + 4.27729857 * x4 + 2.82956604 * x5;
  let b = 0.1066733 + 12.64194608 * x - 60.58204836 * x2 + 110.36276771 * x3 - 89.90310912 * x4 + 27.34824973 * x5;
  return clamp(vec3(r, g, b), vec3(0.0), vec3(1.0));
}

@fragment fn fs(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
  let dims = vec2<f32>(textureDimensions(depthTex));
  let ouv = pos.xy / u.size;
  let uv = vec2(u.m0.x * ouv.x + u.m0.y * ouv.y + u.m0.z, u.m1.x * ouv.x + u.m1.y * ouv.y + u.m1.z);
  let px = vec2<i32>(clamp(uv * dims, vec2(0.0), dims - vec2(1.0)));
  let d = textureLoad(depthTex, px, 0).r;
  // d > 0 is false for 0, negative and NaN; the upper bound rejects +inf.
  if (!(d > 0.0 && d < 1.0e9)) { return vec4(u.invalid.rgb, 1.0); }
  let span = max(u.far - u.near, 1.0e-6);
  return vec4(turbo((d - u.near) / span), 1.0);
}
`;
export type DepthGpu = {
  /** Number of queue.submit calls made by this instance (evidence for "no GPU work when hidden"). */
  submits: number;
  context: GPUCanvasContext;
  format: GPUTextureFormat;
  pipeline: GPURenderPipeline;
  uniform: GPUBuffer;
  texture: GPUTexture | null;
  bind: GPUBindGroup | null;
  destroyed: boolean;
  readonly device: GPUDevice;
  readonly canvas: HTMLCanvasElement;
};

export function createDepthGpu(device: GPUDevice, canvas: HTMLCanvasElement): DepthGpu {
  const ctx = canvas.getContext('webgpu');
  const self = {
    submits: 0,
    texture: null,
    bind: null,
    destroyed: false,
    device,
    canvas,
  } as DepthGpu;
  if (!ctx) throw new Error('webgpu canvas context unavailable');
  self.context = ctx;
  self.format = navigator.gpu.getPreferredCanvasFormat();
  self.context.configure({ device, format: self.format, alphaMode: 'opaque' });
  const module = device.createShaderModule({ code: DEPTH_WGSL });
  self.pipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module, entryPoint: 'vs' },
    fragment: { module, entryPoint: 'fs', targets: [{ format: self.format }] },
    primitive: { topology: 'triangle-list' },
  });
  self.uniform = device.createBuffer({
    size: 64,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  return self;
}

/**
 * Upload tightly packed f32 depth (width*height) and draw with the given range. `uv` maps output
 * (upright) UV to sensor UV (shared/orientation.ts); the canvas must already have the upright size.
 */
export function drawDepthGpu(
  self: DepthGpu,
  depth: Float32Array,
  width: number,
  height: number,
  near: number,
  far: number,
  uv: Affine2x3 = IDENTITY_UV,
): void {
  if (self.destroyed) return;
  // Untrusted dims: never size a texture from them unvalidated.
  if (!isSaneSection(width, height, depth.byteLength, 4)) return;
  const d = self.device;
  if (!self.texture || self.texture.width !== width || self.texture.height !== height) {
    self.texture?.destroy();
    self.texture = d.createTexture({
      size: [width, height],
      format: 'r32float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    self.bind = d.createBindGroup({
      layout: self.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: self.texture.createView() },
        { binding: 1, resource: { buffer: self.uniform } },
      ],
    });
  }
  d.queue.writeTexture(
    { texture: self.texture },
    depth as Float32Array<ArrayBuffer>,
    { bytesPerRow: width * 4 },
    [width, height],
  );
  const [ir, ig, ib] = INVALID_DEPTH_RGB;
  d.queue.writeBuffer(
    self.uniform,
    0,
    new Float32Array([
      near,
      far,
      self.canvas.width,
      self.canvas.height,
      ir,
      ig,
      ib,
      1,
      uv[0],
      uv[1],
      uv[2],
      0,
      uv[3],
      uv[4],
      uv[5],
      0,
    ]),
  );
  const enc = d.createCommandEncoder();
  const pass = enc.beginRenderPass({
    colorAttachments: [
      {
        view: self.context.getCurrentTexture().createView(),
        loadOp: 'clear',
        storeOp: 'store',
        clearValue: { r: 0, g: 0, b: 0, a: 1 },
      },
    ],
  });
  pass.setPipeline(self.pipeline);
  pass.setBindGroup(0, self.bind!);
  pass.draw(3);
  pass.end();
  d.queue.submit([enc.finish()]);
  self.submits++;
}

export function destroyDepthGpu(self: DepthGpu): void {
  if (self.destroyed) return;
  self.destroyed = true;
  self.texture?.destroy();
  self.uniform.destroy();
  try {
    self.context.unconfigure();
  } catch {
    /* canvas may be gone */
  }
}
