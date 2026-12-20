/**
 * Debug tap (decision 0011 #16): read back a region of any graph texture for tests / probes.
 * `rgba16float` / `*32float` / `depth32float` -> Float32Array (halfs decoded), 8-bit unorm ->
 * Uint8Array. Rows come back tightly packed (the 256-byte `bytesPerRow` padding removed).
 * Every graph texture carries COPY_SRC, so any declared resource can be tapped.
 */

/** WebGPU spec values (no globals at module scope). */
const BUF_MAP_READ = 0x0001;
const BUF_COPY_DST = 0x0008;
const MAP_READ = 0x0001;

export interface TexelFormatInfo {
  bytesPerTexel: number;
  channels: number;
  type: 'unorm8' | 'float16' | 'float32';
}

const FORMATS: Partial<Record<GPUTextureFormat, TexelFormatInfo>> = {
  r8unorm: { bytesPerTexel: 1, channels: 1, type: 'unorm8' },
  rg8unorm: { bytesPerTexel: 2, channels: 2, type: 'unorm8' },
  rgba8unorm: { bytesPerTexel: 4, channels: 4, type: 'unorm8' },
  'rgba8unorm-srgb': { bytesPerTexel: 4, channels: 4, type: 'unorm8' },
  bgra8unorm: { bytesPerTexel: 4, channels: 4, type: 'unorm8' },
  'bgra8unorm-srgb': { bytesPerTexel: 4, channels: 4, type: 'unorm8' },
  r16float: { bytesPerTexel: 2, channels: 1, type: 'float16' },
  rg16float: { bytesPerTexel: 4, channels: 2, type: 'float16' },
  rgba16float: { bytesPerTexel: 8, channels: 4, type: 'float16' },
  r32float: { bytesPerTexel: 4, channels: 1, type: 'float32' },
  rg32float: { bytesPerTexel: 8, channels: 2, type: 'float32' },
  rgba32float: { bytesPerTexel: 16, channels: 4, type: 'float32' },
  depth32float: { bytesPerTexel: 4, channels: 1, type: 'float32' },
};

export function texelFormat(format: GPUTextureFormat): TexelFormatInfo {
  const f = FORMATS[format];
  if (!f) throw new Error(`debug tap: format ${format} is not supported`);
  return f;
}

/** `copyTextureToBuffer` needs bytesPerRow to be a multiple of 256. */
export function alignedBytesPerRow(width: number, bytesPerTexel: number): number {
  return Math.ceil((width * bytesPerTexel) / 256) * 256;
}

/** IEEE 754 binary16 -> number. */
export function halfToFloat(h: number): number {
  const s = h & 0x8000 ? -1 : 1;
  const e = (h >> 10) & 0x1f;
  const m = h & 0x3ff;
  if (e === 0) return s * m * 2 ** -24;
  if (e === 31) return m ? NaN : s * Infinity;
  return s * (1 + m / 1024) * 2 ** (e - 15);
}

export interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Default 0. */
  mip?: number;
}

export interface Readback {
  format: GPUTextureFormat;
  width: number;
  height: number;
  channels: number;
  /** Row-major, `channels` values per texel, top row first. */
  data: Float32Array | Uint8Array;
}

/** Unpad mapped rows and decode them (pure; tested without a GPU). */
export function decodeRows(
  mapped: ArrayBuffer,
  format: GPUTextureFormat,
  width: number,
  height: number,
  bytesPerRow: number,
): Readback {
  const f = texelFormat(format);
  const rowBytes = width * f.bytesPerTexel;
  const n = width * height * f.channels;
  const data = f.type === 'unorm8' ? new Uint8Array(n) : new Float32Array(n);
  const perRow = width * f.channels;
  for (let y = 0; y < height; y++) {
    const off = y * bytesPerRow;
    if (f.type === 'unorm8') {
      (data as Uint8Array).set(new Uint8Array(mapped, off, rowBytes), y * perRow);
    } else if (f.type === 'float32') {
      (data as Float32Array).set(new Float32Array(mapped.slice(off, off + rowBytes)), y * perRow);
    } else {
      const h = new Uint16Array(mapped.slice(off, off + rowBytes));
      for (let i = 0; i < perRow; i++) data[y * perRow + i] = halfToFloat(h[i]!);
    }
  }
  return { format, width, height, channels: f.channels, data };
}

/** A sub-rectangle of a decoded readback (pure). */
export function cropReadback(
  rb: Readback,
  x: number,
  y: number,
  width: number,
  height: number,
): Readback {
  const c = rb.channels;
  const data =
    rb.data instanceof Uint8Array
      ? new Uint8Array(width * height * c)
      : new Float32Array(width * height * c);
  for (let r = 0; r < height; r++) {
    const from = ((y + r) * rb.width + x) * c;
    data.set(rb.data.subarray(from, from + width * c), r * width * c);
  }
  return { format: rb.format, width, height, channels: c, data };
}

/**
 * Copy a texture region to a buffer, submit, map and decode. Resolves after the GPU is done.
 * Depth formats can only be copied whole (WebGPU): the whole mip is read and cropped (T415).
 */
export async function readTexture(
  device: GPUDevice,
  texture: GPUTexture,
  region?: Partial<Region>,
): Promise<Readback> {
  const mip = region?.mip ?? 0;
  const mw = Math.max(1, texture.width >> mip);
  const mh = Math.max(1, texture.height >> mip);
  const x = region?.x ?? 0;
  const y = region?.y ?? 0;
  const width = region?.width ?? mw - x;
  const height = region?.height ?? mh - y;
  if (x < 0 || y < 0 || width < 1 || height < 1 || x + width > mw || y + height > mh)
    throw new Error(
      `debug tap: region ${x},${y} ${width}x${height} outside mip ${mip} (${mw}x${mh})`,
    );
  const f = texelFormat(texture.format);
  if (texture.format.startsWith('depth') && (x !== 0 || y !== 0 || width !== mw || height !== mh)) {
    const whole = await readTexture(device, texture, { mip });
    return cropReadback(whole, x, y, width, height);
  }
  const bytesPerRow = alignedBytesPerRow(width, f.bytesPerTexel);
  const buf = device.createBuffer({
    label: 'render-graph debug tap',
    size: bytesPerRow * height,
    usage: BUF_MAP_READ | BUF_COPY_DST,
  });
  try {
    const enc = device.createCommandEncoder({ label: 'render-graph debug tap' });
    enc.copyTextureToBuffer(
      {
        texture,
        mipLevel: mip,
        origin: { x, y },
        aspect: texture.format.startsWith('depth') ? 'depth-only' : 'all',
      },
      { buffer: buf, bytesPerRow, rowsPerImage: height },
      { width, height },
    );
    device.queue.submit([enc.finish()]);
    await buf.mapAsync(MAP_READ);
    const out = decodeRows(
      buf.getMappedRange().slice(0),
      texture.format,
      width,
      height,
      bytesPerRow,
    );
    buf.unmap();
    return out;
  } finally {
    buf.destroy();
  }
}
