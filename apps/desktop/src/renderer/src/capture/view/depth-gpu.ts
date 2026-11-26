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

export class DepthGpu {
  /** Number of queue.submit calls made by this instance (evidence for "no GPU work when hidden"). */
  submits = 0;
  private readonly context: GPUCanvasContext;
  private readonly format: GPUTextureFormat;
  private readonly pipeline: GPURenderPipeline;
  private readonly uniform: GPUBuffer;
  private texture: GPUTexture | null = null;
  private bind: GPUBindGroup | null = null;
  private destroyed = false;

  constructor(
    private readonly device: GPUDevice,
    private readonly canvas: HTMLCanvasElement,
  ) {
    const ctx = canvas.getContext('webgpu');
    if (!ctx) throw new Error('webgpu canvas context unavailable');
    this.context = ctx;
    this.format = navigator.gpu.getPreferredCanvasFormat();
    this.context.configure({ device, format: this.format, alphaMode: 'opaque' });
    const module = device.createShaderModule({ code: DEPTH_WGSL });
    this.pipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list' },
    });
    this.uniform = device.createBuffer({
      size: 64,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
  }

  /**
   * Upload tightly packed f32 depth (width*height) and draw with the given range. `uv` maps output
   * (upright) UV to sensor UV (shared/orientation.ts); the canvas must already have the upright size.
   */
  draw(
    depth: Float32Array,
    width: number,
    height: number,
    near: number,
    far: number,
    uv: Affine2x3 = IDENTITY_UV,
  ): void {
    if (this.destroyed) return;
    // Untrusted dims: never size a texture from them unvalidated.
    if (!isSaneSection(width, height, depth.byteLength, 4)) return;
    const d = this.device;
    if (!this.texture || this.texture.width !== width || this.texture.height !== height) {
      this.texture?.destroy();
      this.texture = d.createTexture({
        size: [width, height],
        format: 'r32float',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      this.bind = d.createBindGroup({
        layout: this.pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: this.texture.createView() },
          { binding: 1, resource: { buffer: this.uniform } },
        ],
      });
    }
    d.queue.writeTexture(
      { texture: this.texture },
      depth as Float32Array<ArrayBuffer>,
      { bytesPerRow: width * 4 },
      [width, height],
    );
    const [ir, ig, ib] = INVALID_DEPTH_RGB;
    d.queue.writeBuffer(
      this.uniform,
      0,
      new Float32Array([
        near,
        far,
        this.canvas.width,
        this.canvas.height,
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
          view: this.context.getCurrentTexture().createView(),
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
        },
      ],
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bind!);
    pass.draw(3);
    pass.end();
    d.queue.submit([enc.finish()]);
    this.submits++;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.texture?.destroy();
    this.uniform.destroy();
    try {
      this.context.unconfigure();
    } catch {
      /* canvas may be gone */
    }
  }
}
