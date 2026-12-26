/**
 * M4T (plan f4-m4-materials.md T7): the bytes of an image file -> a GPU texture with all its mips. The
 * texels are the file's: no colour conversion, no premultiplied alpha; `srgb` = an sRGB format, so a
 * shader reads (and the mips are averaged) linear. Row 0 = the top of the image = v 0.
 */
import type { TextureColorSpace } from '@render-riff/scene';

/** A larger image is made smaller. */
export const MAX_TEXTURE_SIZE = 4096;

export type DecodedImage = {
  readonly source: ImageBitmap;
  readonly width: number;
  readonly height: number;
  /** The size in the file, when that was too large. */
  readonly shrunkFrom: readonly [number, number] | null;
};

const RAW: ImageBitmapOptions = { colorSpaceConversion: 'none', premultiplyAlpha: 'none' };

/** Rejects for bytes that are no image. */
export async function decodeImage(data: Uint8Array<ArrayBuffer>): Promise<DecodedImage> {
  const full = await createImageBitmap(new Blob([data]), RAW);
  const { width, height } = full;
  const scale = MAX_TEXTURE_SIZE / Math.max(width, height);
  if (scale >= 1) return { source: full, width, height, shrunkFrom: null };
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  try {
    const source = await createImageBitmap(full, {
      ...RAW,
      ...{ resizeWidth: w, resizeHeight: h, resizeQuality: 'high' },
    });
    return { source, width: w, height: h, shrunkFrom: [width, height] };
  } finally {
    full.close();
  }
}

/** The sizes of a texture's mips, the full one first. */
export function mipSizes(width: number, height: number): [number, number][] {
  const out: [number, number][] = [[width, height]];
  for (let [w, h] = [width, height]; w > 1 || h > 1;)
    out.push([(w = Math.max(1, w >> 1)), (h = Math.max(1, h >> 1))]);
  return out;
}

/** What a texture of this size takes on the GPU, mips included. */
export const textureBytes = (width: number, height: number): number =>
  mipSizes(width, height).reduce((sum, [w, h]) => sum + w * h * 4, 0);

const FORMATS = { srgb: 'rgba8unorm-srgb', linear: 'rgba8unorm' } as const;
/** TEXTURE_BINDING | COPY_DST | RENDER_ATTACHMENT (the copy of an image needs the last one too). */
const USAGE = 0x04 | 0x02 | 0x10;

/** Rejects when the GPU has no memory for it. */
export async function uploadImage(
  device: GPUDevice,
  image: DecodedImage,
  colorSpace: TextureColorSpace,
  label: string,
): Promise<GPUTexture> {
  const { width, height } = image;
  device.pushErrorScope('validation');
  device.pushErrorScope('out-of-memory');
  const texture = device.createTexture({
    label,
    size: [width, height],
    format: FORMATS[colorSpace],
    mipLevelCount: mipSizes(width, height).length,
    usage: USAGE,
  });
  device.queue.copyExternalImageToTexture(
    { source: image.source },
    { texture, premultipliedAlpha: false },
    [width, height],
  );
  drawMips(device, texture);
  const errors = await Promise.all([device.popErrorScope(), device.popErrorScope()]);
  const error = errors.find((e) => e !== null);
  if (!error) return texture;
  texture.destroy();
  throw new Error(error.message || 'out of GPU memory');
}

const MIP_WGSL = /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var smp: sampler;
struct Out { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> Out {
  let uv = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return Out(vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0), uv);
}
@fragment fn fs(v: Out) -> @location(0) vec4f { return textureSampleLevel(src, smp, v.uv, 0.0); }
`;

type MipDraw = { pipeline: GPURenderPipeline; sampler: GPUSampler };
const mipDraws = new WeakMap<GPUDevice, Map<GPUTextureFormat, MipDraw>>();

function mipDraw(device: GPUDevice, format: GPUTextureFormat): MipDraw {
  let byFormat = mipDraws.get(device);
  if (!byFormat) mipDraws.set(device, (byFormat = new Map()));
  let d = byFormat.get(format);
  if (d) return d;
  const module = device.createShaderModule({ label: 'texture mips', code: MIP_WGSL });
  d = {
    pipeline: device.createRenderPipeline({
      label: 'texture mips',
      layout: 'auto',
      vertex: { module },
      fragment: { module, targets: [{ format }] },
    }),
    sampler: device.createSampler({ magFilter: 'linear', minFilter: 'linear' }),
  };
  byFormat.set(format, d);
  return d;
}

/** Each mip = the one before, averaged 2 x 2. Its own submit: no frame has this work in it. */
function drawMips(device: GPUDevice, texture: GPUTexture): void {
  if (texture.mipLevelCount < 2) return;
  const { pipeline, sampler } = mipDraw(device, texture.format);
  const encoder = device.createCommandEncoder({ label: 'texture mips' });
  const level = (baseMipLevel: number) => texture.createView({ baseMipLevel, mipLevelCount: 1 });
  for (let i = 1; i < texture.mipLevelCount; i++) {
    const rp = encoder.beginRenderPass({
      label: 'texture mips',
      colorAttachments: [{ view: level(i), loadOp: 'clear', storeOp: 'store' }],
    });
    rp.setPipeline(pipeline);
    rp.setBindGroup(
      0,
      device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: level(i - 1) },
          { binding: 1, resource: sampler },
        ],
      }),
    );
    rp.draw(3);
    rp.end();
  }
  device.queue.submit([encoder.finish()]);
}
