/**
 * Resource declarations (plain data, JSON-exportable) and their allocation.
 *
 * - Textures are sized relative to a view's render size (`{ scale }`, default `{ scale: 1 }`) or
 *   absolutely (`{ width, height }`). Every texture is instantiated per view (scene view and game
 *   view each own their targets); `scope: 'global'` (absolute size only) shares one instance.
 * - No pooling / aliasing (decision 0011 #10): each declared resource is one GPU object per view.
 *   It is (re)created when its resolved descriptor changes (render size, format, mips, usage); the
 *   handle's `version` bumps so passes rebuild bind groups.
 * - `external: true` textures are not allocated: the view provides them per frame
 *   (`View.external`, e.g. the canvas texture or a capture map).
 *
 * Usage flags are names (not GPU bit masks) so declarations stay plain data and this module runs
 * in Node (tests) where the `GPUTextureUsage` globals do not exist; the numeric values below are
 * the WebGPU spec values.
 */

export const DEFAULT_COLOR_FORMAT: GPUTextureFormat = 'rgba16float';
export const DEFAULT_DEPTH_FORMAT: GPUTextureFormat = 'depth32float';

export type TextureUsageName = 'render' | 'sampled' | 'storage' | 'copy-src' | 'copy-dst';
export type BufferUsageName =
  'uniform' | 'storage' | 'vertex' | 'index' | 'indirect' | 'copy-src' | 'copy-dst';

/** WebGPU spec values of GPUTextureUsage. */
export const TEXTURE_USAGE_BITS: Record<TextureUsageName, number> = {
  'copy-src': 0x01,
  'copy-dst': 0x02,
  sampled: 0x04,
  storage: 0x08,
  render: 0x10,
};

/** WebGPU spec values of GPUBufferUsage. */
export const BUFFER_USAGE_BITS: Record<BufferUsageName, number> = {
  'copy-src': 0x0004,
  'copy-dst': 0x0008,
  index: 0x0010,
  vertex: 0x0020,
  uniform: 0x0040,
  storage: 0x0080,
  indirect: 0x0100,
};

export type TextureSize = { scale: number } | { width: number; height: number };

export interface TextureDecl {
  kind: 'texture';
  name: string;
  /** Default `rgba16float` (scene / bloom chain, decision 0011 #11). */
  format?: GPUTextureFormat;
  /** Default `{ scale: 1 }` = the view's render size. */
  size?: TextureSize;
  /** A count, or `'full'` = down to 1x1. Default 1. */
  mips?: number | 'full';
  /** Default `['render', 'sampled']`; `copy-src` is always added (debug tap). */
  usage?: TextureUsageName[];
  /** `'view'` (default): one per view. `'global'`: one shared (absolute size only). */
  scope?: 'view' | 'global';
  /** Provided by the view each frame (`View.external`), never allocated. */
  external?: boolean;
}

export interface BufferDecl {
  kind: 'buffer';
  name: string;
  /** Bytes. */
  size: number;
  usage: BufferUsageName[];
  scope?: 'view' | 'global';
}

export type ResourceDecl = TextureDecl | BufferDecl;

/** Size helpers for declarations. */
export const relative = (scale = 1): TextureSize => ({ scale });
export const absolute = (width: number, height: number): TextureSize => ({ width, height });

export const isDepthFormat = (f: GPUTextureFormat): boolean => f.startsWith('depth');

/** Full mip chain length for a size (floor(log2(max)) + 1). */
export function fullMipCount(width: number, height: number): number {
  return Math.floor(Math.log2(Math.max(1, width, height))) + 1;
}

/** `round(base * scale)`, at least 1. */
export function scaleSize(
  base: { width: number; height: number },
  scale: number,
): { width: number; height: number } {
  if (!(scale > 0) || !Number.isFinite(scale)) throw new Error(`scale must be > 0 (got ${scale})`);
  return {
    width: Math.max(1, Math.round(base.width * scale)),
    height: Math.max(1, Math.round(base.height * scale)),
  };
}

export interface ResolvedTexture {
  name: string;
  format: GPUTextureFormat;
  width: number;
  height: number;
  mipLevelCount: number;
  usage: number;
}

export function textureUsageBits(names: readonly TextureUsageName[]): number {
  return names.reduce((m, n) => m | TEXTURE_USAGE_BITS[n], 0);
}

export function bufferUsageBits(names: readonly BufferUsageName[]): number {
  return names.reduce((m, n) => m | BUFFER_USAGE_BITS[n], 0);
}

export function validateDecl(d: ResourceDecl): void {
  if (!d.name) throw new Error('resource without a name');
  if (d.kind === 'buffer') {
    if (!(d.size > 0) || !Number.isInteger(d.size))
      throw new Error(`buffer ${d.name}: size must be a positive integer (got ${d.size})`);
    return;
  }
  const size = d.size ?? { scale: 1 };
  if ('scale' in size) {
    if (!(size.scale > 0)) throw new Error(`texture ${d.name}: scale must be > 0`);
    if (d.scope === 'global')
      throw new Error(`texture ${d.name}: a global texture needs an absolute size`);
  } else if (!(size.width >= 1 && size.height >= 1)) {
    throw new Error(`texture ${d.name}: absolute size must be >= 1x1`);
  }
  if (d.mips !== undefined && d.mips !== 'full' && !(Number.isInteger(d.mips) && d.mips >= 1))
    throw new Error(`texture ${d.name}: mips must be an integer >= 1 or 'full'`);
}

/** The concrete descriptor of a texture for a view whose render size is `viewSize`. */
export function resolveTexture(
  d: TextureDecl,
  viewSize: { width: number; height: number },
): ResolvedTexture {
  const size = d.size ?? { scale: 1 };
  const { width, height } = 'scale' in size ? scaleSize(viewSize, size.scale) : size;
  const full = fullMipCount(width, height);
  const mipLevelCount = d.mips === 'full' ? full : Math.min(d.mips ?? 1, full);
  const usage = textureUsageBits([...(d.usage ?? ['render', 'sampled']), 'copy-src']);
  return {
    name: d.name,
    format: d.format ?? DEFAULT_COLOR_FORMAT,
    width,
    height,
    mipLevelCount,
    usage,
  };
}

export function sameTexture(a: ResolvedTexture, b: ResolvedTexture): boolean {
  return (
    a.format === b.format &&
    a.width === b.width &&
    a.height === b.height &&
    a.mipLevelCount === b.mipLevelCount &&
    a.usage === b.usage
  );
}

export interface TextureHandle {
  kind: 'texture';
  name: string;
  texture: GPUTexture;
  /** Default view (all mips). */
  view: GPUTextureView;
  format: GPUTextureFormat;
  width: number;
  height: number;
  mipLevelCount: number;
  /** Bumped on every (re)allocation (or when an external texture object changes). */
  version: number;
  /** A view of one mip level (cached). */
  mip(level: number): GPUTextureView;
}

export interface BufferHandle {
  kind: 'buffer';
  name: string;
  buffer: GPUBuffer;
  size: number;
  version: number;
}

export type ResourceHandle = TextureHandle | BufferHandle;

/** The part of GPUDevice the pool needs (tests pass a fake). */
export type ResourceDevice = Pick<GPUDevice, 'createTexture' | 'createBuffer'>;

interface TextureSlot {
  resolved: ResolvedTexture;
  handle: TextureHandle;
}

function makeTextureHandle(
  name: string,
  texture: GPUTexture,
  r: Pick<ResolvedTexture, 'format' | 'width' | 'height' | 'mipLevelCount'>,
  version: number,
): TextureHandle {
  const mips = new Map<number, GPUTextureView>();
  return {
    kind: 'texture',
    name,
    texture,
    view: texture.createView(),
    format: r.format,
    width: r.width,
    height: r.height,
    mipLevelCount: r.mipLevelCount,
    version,
    mip(level: number) {
      let v = mips.get(level);
      if (!v) {
        if (level < 0 || level >= r.mipLevelCount)
          throw new Error(`${name}: mip ${level} out of range (0..${r.mipLevelCount - 1})`);
        v = texture.createView({ baseMipLevel: level, mipLevelCount: 1 });
        mips.set(level, v);
      }
      return v;
    },
  };
}

/**
 * Allocates the declared resources per view (key `view\0name`, or `\0name` for global ones) and
 * reallocates when the resolved descriptor changes. Never aliases two declarations.
 */
export class ResourcePool {
  private readonly textures = new Map<string, TextureSlot>();
  private readonly buffers = new Map<string, BufferHandle>();
  private readonly externals = new Map<string, TextureHandle>();
  private version = 0;
  /** Number of GPU objects created so far (tests: reallocation happens only on change). */
  allocations = 0;

  constructor(private readonly device: ResourceDevice) {}

  private key(d: ResourceDecl, view: string): string {
    return d.scope === 'global' ? `\0${d.name}` : `${view}\0${d.name}`;
  }

  texture(
    d: TextureDecl,
    view: string,
    viewSize: { width: number; height: number },
  ): TextureHandle {
    if (d.external) throw new Error(`texture ${d.name} is external: use external()`);
    const key = this.key(d, view);
    const r = resolveTexture(d, viewSize);
    const slot = this.textures.get(key);
    if (slot && sameTexture(slot.resolved, r)) return slot.handle;
    slot?.handle.texture.destroy();
    const texture = this.device.createTexture({
      label: `${view}/${d.name}`,
      size: { width: r.width, height: r.height },
      format: r.format,
      mipLevelCount: r.mipLevelCount,
      usage: r.usage,
    });
    this.allocations++;
    const handle = makeTextureHandle(d.name, texture, r, ++this.version);
    this.textures.set(key, { resolved: r, handle });
    return handle;
  }

  /** Wraps a view-provided texture; the version bumps when the object changes. */
  external(d: TextureDecl, view: string, texture: GPUTexture): TextureHandle {
    const key = `${view}\0${d.name}`;
    const prev = this.externals.get(key);
    if (prev && prev.texture === texture) return prev;
    const handle = makeTextureHandle(
      d.name,
      texture,
      {
        format: texture.format,
        width: texture.width,
        height: texture.height,
        mipLevelCount: texture.mipLevelCount,
      },
      ++this.version,
    );
    this.externals.set(key, handle);
    return handle;
  }

  buffer(d: BufferDecl, view: string): BufferHandle {
    const key = this.key(d, view);
    const usage = bufferUsageBits(d.usage);
    const prev = this.buffers.get(key);
    if (prev && prev.size === d.size && prev.buffer.usage === usage) return prev;
    prev?.buffer.destroy();
    const buffer = this.device.createBuffer({ label: `${view}/${d.name}`, size: d.size, usage });
    this.allocations++;
    const handle: BufferHandle = {
      kind: 'buffer',
      name: d.name,
      buffer,
      size: d.size,
      version: ++this.version,
    };
    this.buffers.set(key, handle);
    return handle;
  }

  /** Destroy one resource everywhere (its declaration was removed). */
  releaseResource(name: string): void {
    for (const [k, s] of this.textures)
      if (k.endsWith(`\0${name}`)) {
        s.handle.texture.destroy();
        this.textures.delete(k);
      }
    for (const [k, b] of this.buffers)
      if (k.endsWith(`\0${name}`)) {
        b.buffer.destroy();
        this.buffers.delete(k);
      }
    for (const k of [...this.externals.keys()])
      if (k.endsWith(`\0${name}`)) this.externals.delete(k);
  }

  /** Destroy a view's resources (the view will not be rendered any more). */
  releaseView(view: string): void {
    const prefix = `${view}\0`;
    for (const [k, s] of this.textures)
      if (k.startsWith(prefix)) {
        s.handle.texture.destroy();
        this.textures.delete(k);
      }
    for (const [k, b] of this.buffers)
      if (k.startsWith(prefix)) {
        b.buffer.destroy();
        this.buffers.delete(k);
      }
    for (const k of [...this.externals.keys()]) if (k.startsWith(prefix)) this.externals.delete(k);
  }

  destroy(): void {
    for (const s of this.textures.values()) s.handle.texture.destroy();
    for (const b of this.buffers.values()) b.buffer.destroy();
    this.textures.clear();
    this.buffers.clear();
    this.externals.clear();
  }
}
