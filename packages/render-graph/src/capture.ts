/**
 * Frame capture (D401, decision 0015 Q62-Q65: the editor's Frame Debugger). One frame of one view
 * is recorded while the graph executes it, without a second render:
 *
 * - every pass the view ran, in declaration order (compute nodes included), with its queue, the
 *   resources it declared (format, size), counters (render / compute passes, draws, dispatches,
 *   instances) and the pipelines it set (blend / depth state from the descriptor registry below);
 * - after each pass, a snapshot of its main written colour target (and, through
 *   `CaptureRequest.extraTargets`, e.g. the G-buffer channels) downscaled to `snapshotHeight` rows
 *   (nearest: raw values are kept) into `rgba16float`, read back as half floats.
 *
 * Zero cost when not capturing: the graph checks one field per frame; the counting encoder
 * proxies, the snapshot blits and the extra timer markers exist only in the captured frame.
 * The pipeline descriptor registry (`trackDevicePipelines`) costs one WeakMap entry per pipeline
 * creation, never per frame.
 *
 * Memory bound: the snapshots of one capture take at most `maxBytes` (default CAPTURE_MAX_BYTES)
 * of GPU staging buffers and the same of CPU memory (`SnapshotBudget`: every main target is
 * reserved first, extra targets take what is left, in pass order; the rest are listed in
 * `skipped` with reason `budget`). Snapshots are taken only of work the pass did: a pass that
 * recorded no GPU command gets none (`no-work`), an extra target only when the pass attached it. The
 * blit targets are shared scratch textures (one per snapshot size), destroyed after the submit.
 *
 * Pure parts (planning, counters, descriptor summaries, decoding) run in Node tests; the GPU
 * parts (`createCaptureBlitter`, the readback) need a device.
 */
import type { GraphPass } from './pass';
import { alignedBytesPerRow } from './readback';
import type { ResourceDecl } from './resources';

/** Snapshot rows (the Frame Debugger's ~480p preview). */
export const CAPTURE_SNAPSHOT_HEIGHT = 480;
/** Snapshot bytes of one capture (GPU staging; the CPU copies are the same size or less). */
export const CAPTURE_MAX_BYTES = 96 * 1024 * 1024;
/** Bytes of a "Full size" capture of ONE target (a 4K rgba16float target is 66 MB). */
export const CAPTURE_FULL_MAX_BYTES = 160 * 1024 * 1024;
/** Every snapshot is stored as rgba16float (8 bytes per texel). */
export const SNAPSHOT_FORMAT: GPUTextureFormat = 'rgba16float';
export const SNAPSHOT_BYTES_PER_TEXEL = 8;

/** What a pass's shader is (D401 "shader source"). */
export interface PassSource {
  /** Built-in WGSL: the source files that hold the pass's shaders (repo-relative). */
  wgsl?: readonly string[];
  /** Editable user functions the pass runs (ids of the editor's function registry). */
  functions?: readonly string[];
  /** The project files that define the pass (`post/<id>.post.json`). */
  files?: readonly string[];
}

export interface CaptureRequest {
  /** View to capture (default: the first view of the frame). */
  view?: string;
  /** Snapshot rows (default CAPTURE_SNAPSHOT_HEIGHT; Infinity = full size). */
  snapshotHeight?: number;
  /** Snapshot bytes bound (default CAPTURE_MAX_BYTES; CAPTURE_FULL_MAX_BYTES for `only`). */
  maxBytes?: number;
  /** "Full size": snapshot only this target after this pass (at full size by default). */
  only?: { pass: string; resource: string };
  /** More targets to snapshot after a pass (e.g. the G-buffer channels of its writers). */
  extraTargets?: (p: GraphPass) => readonly string[];
  /** Shader source of a pass the pass itself does not describe (`GraphPass.source`). */
  source?: (p: GraphPass) => PassSource | undefined;
}

export interface CaptureResource {
  name: string;
  kind: 'texture' | 'buffer';
  format?: string;
  width?: number;
  height?: number;
  mips?: number;
  /** Buffer bytes. */
  size?: number;
  external?: boolean;
}

export interface PassCounters {
  renderPasses: number;
  computePasses: number;
  draws: number;
  drawsIndexed: number;
  drawsIndirect: number;
  /** Direct draws only (an indirect draw's count lives on the GPU). */
  instances: number;
  /** Direct draws only. */
  vertices: number;
  dispatches: number;
  dispatchesIndirect: number;
  workgroups: number;
  bundles: number;
  /** Copy / clear commands on the encoder (copy*To*, clearBuffer). */
  copies: number;
}

export interface BlendInfo {
  color: string;
  alpha: string;
}

export interface PipelineInfo {
  kind: 'render' | 'compute';
  label: string;
  /** Shader module label + entry point per stage. */
  stages: Array<{ stage: 'vertex' | 'fragment' | 'compute'; module: string; entryPoint: string }>;
  targets: Array<{ format: string; blend: BlendInfo | null; writeMask: number }>;
  depth: { format: string; write: boolean; compare: string } | null;
  topology?: string;
  cullMode?: string;
}

export interface AttachmentInfo {
  colors: Array<{ resource: string | null; loadOp: string; storeOp: string }>;
  depth: {
    resource: string | null;
    loadOp: string | null;
    storeOp: string | null;
    readOnly: boolean;
  } | null;
}

export interface CapturePass {
  /** Position in the capture (declaration order). */
  index: number;
  name: string;
  queue: string;
  /** Which hooks ran in the captured frame. */
  phases: Array<'compute' | 'encode'>;
  /** GPU ms averaged over the timer window (null: no timestamp-query / no sample). */
  gpuMs: number | null;
  gpuMsRaw: number | null;
  /** CPU ms of this frame's encode (+ compute). */
  cpuMs: number;
  reads: CaptureResource[];
  writes: CaptureResource[];
  counters: PassCounters;
  /** Distinct pipelines the pass set (unknown = created before tracking: label only). */
  pipelines: PipelineInfo[];
  attachments: AttachmentInfo[];
  source: PassSource | null;
  /** Indices into `GraphCapture.snapshots`. */
  snapshots: number[];
  /** The pass threw in this frame (the graph disabled / skipped it). */
  error?: string;
}

export interface CaptureSnapshot {
  pass: string;
  resource: string;
  /** Format of the source target (the snapshot itself is rgba16float). */
  format: string;
  srcWidth: number;
  srcHeight: number;
  width: number;
  height: number;
  /**
   * rgba16float texels, tight rows, top row first (`width * height * 4` halfs). A depth source
   * reads (d, 0, 0, 1); a two-channel source (r, g, 0, 1); `-srgb` sources are decoded to linear.
   */
  data: ArrayBuffer;
}

export interface CaptureSkip {
  pass: string;
  resource: string;
  reason: 'budget' | 'no-work' | 'external' | 'buffer' | 'format' | 'not-sampled' | 'error';
}

export interface GraphCapture {
  view: string;
  frameIndex: number;
  time: number;
  renderSize: { width: number; height: number };
  queues: string[];
  passes: CapturePass[];
  snapshots: CaptureSnapshot[];
  skipped: CaptureSkip[];
  /** Snapshot bytes (GPU staging) and the bound they were planned under. */
  bytes: number;
  maxBytes: number;
  snapshotHeight: number;
  stats: {
    /** submit -> GPU done of the captured frame (ms, wall clock). */
    frameSpanMs: number | null;
    /** The graph's averaged frame span before the capture (ms). */
    baselineSpanMs: number | null;
    /** CPU ms of the captured frame's execute (all views). */
    executeMs: number;
    /** Readback (map + copy) ms after the GPU finished. */
    readbackMs: number;
  };
}

// ---- counters ----

export function createPassCounters(): PassCounters {
  return {
    renderPasses: 0,
    computePasses: 0,
    draws: 0,
    drawsIndexed: 0,
    drawsIndirect: 0,
    instances: 0,
    vertices: 0,
    dispatches: 0,
    dispatchesIndirect: 0,
    workgroups: 0,
    bundles: 0,
    copies: 0,
  };
}

/** What one pass did in the captured frame (filled by the recording encoder). */
export type PassRecording = {
  counters: PassCounters;
  pipelines: Set<object>;
  attachments: AttachmentInfo[];
};

export function createPassRecording(): PassRecording {
  return { counters: createPassCounters(), pipelines: new Set(), attachments: [] };
}

/** Did the pass record any GPU command (render / compute pass, copy, clear)? */
export function recordedWork(rec: PassRecording): boolean {
  const c = rec.counters;
  return c.renderPasses + c.computePasses + c.copies > 0;
}

/**
 * Did the pass write `resource` through an attachment it opened (a read-only depth does not
 * count)? Unknown when an attachment view is not a graph view: then true (snapshot to be safe).
 */
export function attachedTarget(rec: PassRecording, resource: string): boolean {
  if (rec.counters.copies > 0 || rec.counters.computePasses > 0) return true;
  for (const a of rec.attachments) {
    for (const col of a.colors)
      if (col.resource === null || col.resource.split(' ')[0] === resource) return true;
    const d = a.depth;
    if (d && !d.readOnly && (d.resource === null || d.resource.split(' ')[0] === resource))
      return true;
  }
  return false;
}

/**
 * A proxy of `target` whose `overrides` replace members; every other method is bound to the real
 * object (WebGPU methods check `this`).
 */
function proxyOf<T extends object>(target: T, overrides: Record<string, unknown>): T {
  return new Proxy(target, {
    get(t, key) {
      if (typeof key === 'string' && Object.prototype.hasOwnProperty.call(overrides, key))
        return overrides[key];
      const v = Reflect.get(t, key, t) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    },
  });
}

const viewName = (names: ReadonlyMap<object, string> | undefined, v: unknown): string | null =>
  v ? (names?.get(v as object) ?? null) : null;

/**
 * The counting encoder of one pass in the captured frame: render / compute passes it opens are
 * proxies that count draws / dispatches / instances and collect the pipelines set. `views` maps
 * the graph's texture views to resource names (attachments).
 */
export function recordingEncoder(
  encoder: GPUCommandEncoder,
  rec: PassRecording,
  views?: ReadonlyMap<object, string>,
): GPUCommandEncoder {
  const c = rec.counters;
  const setPipeline = (real: { setPipeline(p: unknown): void }) => (p: object) => {
    rec.pipelines.add(p);
    real.setPipeline(p);
  };
  const copy =
    (
      key:
        | 'copyBufferToBuffer'
        | 'copyBufferToTexture'
        | 'copyTextureToBuffer'
        | 'copyTextureToTexture'
        | 'clearBuffer',
    ) =>
    (...args: unknown[]) => {
      c.copies++;
      return (encoder[key] as (...a: unknown[]) => unknown).apply(encoder, args);
    };
  return proxyOf(encoder, {
    copyBufferToBuffer: copy('copyBufferToBuffer'),
    copyBufferToTexture: copy('copyBufferToTexture'),
    copyTextureToBuffer: copy('copyTextureToBuffer'),
    copyTextureToTexture: copy('copyTextureToTexture'),
    clearBuffer: copy('clearBuffer'),
    beginRenderPass: (desc: GPURenderPassDescriptor) => {
      c.renderPasses++;
      const ds = desc.depthStencilAttachment;
      rec.attachments.push({
        colors: [...(desc.colorAttachments ?? [])].flatMap((a) =>
          a ? [{ resource: viewName(views, a.view), loadOp: a.loadOp, storeOp: a.storeOp }] : [],
        ),
        depth: ds
          ? {
              resource: viewName(views, ds.view),
              loadOp: ds.depthLoadOp ?? null,
              storeOp: ds.depthStoreOp ?? null,
              readOnly: !!ds.depthReadOnly,
            }
          : null,
      });
      const real = encoder.beginRenderPass(desc);
      return proxyOf(real, {
        setPipeline: setPipeline(real as never),
        draw: (vertexCount: number, instanceCount = 1, ...rest: number[]) => {
          c.draws++;
          c.instances += instanceCount;
          c.vertices += vertexCount * instanceCount;
          real.draw(vertexCount, instanceCount, ...rest);
        },
        drawIndexed: (indexCount: number, instanceCount = 1, ...rest: number[]) => {
          c.drawsIndexed++;
          c.instances += instanceCount;
          c.vertices += indexCount * instanceCount;
          real.drawIndexed(indexCount, instanceCount, ...rest);
        },
        drawIndirect: (b: GPUBuffer, o: number) => {
          c.drawsIndirect++;
          real.drawIndirect(b, o);
        },
        drawIndexedIndirect: (b: GPUBuffer, o: number) => {
          c.drawsIndirect++;
          real.drawIndexedIndirect(b, o);
        },
        executeBundles: (bundles: Iterable<GPURenderBundle>) => {
          const list = [...bundles];
          c.bundles += list.length;
          real.executeBundles(list);
        },
      });
    },
    beginComputePass: (desc?: GPUComputePassDescriptor) => {
      c.computePasses++;
      const real = encoder.beginComputePass(desc);
      return proxyOf(real, {
        setPipeline: setPipeline(real as never),
        dispatchWorkgroups: (x: number, y = 1, z = 1) => {
          c.dispatches++;
          c.workgroups += x * y * z;
          real.dispatchWorkgroups(x, y, z);
        },
        dispatchWorkgroupsIndirect: (b: GPUBuffer, o: number) => {
          c.dispatchesIndirect++;
          real.dispatchWorkgroupsIndirect(b, o);
        },
      });
    },
  });
}

// ---- pipeline descriptors ----

const PIPELINES = new WeakMap<object, PipelineInfo>();
const TRACKED = new WeakSet<object>();

const blendText = (b: GPUBlendComponent | undefined): string =>
  `${b?.operation ?? 'add'}(${b?.srcFactor ?? 'one'}, ${b?.dstFactor ?? 'zero'})`;

const moduleLabel = (m: GPUShaderModule | undefined): string => m?.label || '(unlabelled)';

export function describeRenderPipeline(d: GPURenderPipelineDescriptor): PipelineInfo {
  const stages: PipelineInfo['stages'] = [
    {
      stage: 'vertex',
      module: moduleLabel(d.vertex.module),
      entryPoint: d.vertex.entryPoint ?? '(default)',
    },
  ];
  if (d.fragment)
    stages.push({
      stage: 'fragment',
      module: moduleLabel(d.fragment.module),
      entryPoint: d.fragment.entryPoint ?? '(default)',
    });
  return {
    kind: 'render',
    label: d.label ?? '',
    stages,
    targets: [...(d.fragment?.targets ?? [])].flatMap((t) =>
      t
        ? [
            {
              format: t.format,
              blend: t.blend
                ? { color: blendText(t.blend.color), alpha: blendText(t.blend.alpha) }
                : null,
              writeMask: t.writeMask ?? 0xf,
            },
          ]
        : [],
    ),
    depth: d.depthStencil
      ? {
          format: d.depthStencil.format,
          write: !!d.depthStencil.depthWriteEnabled,
          compare: d.depthStencil.depthCompare ?? 'always',
        }
      : null,
    topology: d.primitive?.topology ?? 'triangle-list',
    cullMode: d.primitive?.cullMode ?? 'none',
  };
}

export function describeComputePipeline(d: GPUComputePipelineDescriptor): PipelineInfo {
  return {
    kind: 'compute',
    label: d.label ?? '',
    stages: [
      {
        stage: 'compute',
        module: moduleLabel(d.compute.module),
        entryPoint: d.compute.entryPoint ?? '(default)',
      },
    ],
    targets: [],
    depth: null,
  };
}

/** The descriptor summary of a pipeline created on a tracked device (label only otherwise). */
export function pipelineInfo(p: object): PipelineInfo {
  return (
    PIPELINES.get(p) ?? {
      kind: 'render',
      label: (p as { label?: string }).label ?? '',
      stages: [],
      targets: [],
      depth: null,
    }
  );
}

/**
 * Remember every pipeline's descriptor summary from now on (blend / depth state for the Frame
 * Debugger): wraps the device's four pipeline factories once. Cost: one WeakMap entry per
 * pipeline creation.
 */
export function trackDevicePipelines(device: GPUDevice): void {
  if (TRACKED.has(device)) return;
  TRACKED.add(device);
  const d = device as unknown as Record<string, unknown>;
  // a Proxy with an apply trap: every other property of the factory (e.g. a test spy's state)
  // stays reachable
  const wrap = (key: string, describe: (desc: never) => PipelineInfo, async: boolean) => {
    const real = d[key];
    if (typeof real !== 'function') return;
    d[key] = new Proxy(real, {
      apply(target, _this, args: unknown[]) {
        const out = Reflect.apply(target as (...a: unknown[]) => unknown, device, args) as unknown;
        const note = (p: unknown) => {
          try {
            if (p && typeof p === 'object') PIPELINES.set(p, describe(args[0] as never));
          } catch {
            // an odd descriptor: the pipeline still works, the debugger shows its label only
          }
          return p;
        };
        return async ? (out as Promise<unknown>).then(note) : note(out);
      },
    });
  };
  wrap('createRenderPipeline', describeRenderPipeline, false);
  wrap('createComputePipeline', describeComputePipeline, false);
  wrap('createRenderPipelineAsync', describeRenderPipeline, true);
  wrap('createComputePipelineAsync', describeComputePipeline, true);
}

// ---- snapshots: planning ----

/** Snapshot size: `height` rows at most, aspect kept. */
export function snapshotSize(
  width: number,
  height: number,
  maxHeight: number = CAPTURE_SNAPSHOT_HEIGHT,
): { width: number; height: number } {
  if (!(height > maxHeight)) return { width, height };
  return { width: Math.max(1, Math.round((width * maxHeight) / height)), height: maxHeight };
}

/** GPU staging bytes of a snapshot of this size (rows padded to 256 bytes). */
export function snapshotBytes(width: number, height: number): number {
  return alignedBytesPerRow(width, SNAPSHOT_BYTES_PER_TEXEL) * height;
}

/** How a format is read by the snapshot blit (null: not supported). */
export function snapshotSampleKind(format: string): 'float' | 'depth' | null {
  if (format.startsWith('depth')) return 'depth';
  if (format.startsWith('stencil')) return null;
  if (/(uint|sint)$/.test(format)) return null;
  if (/(float|unorm|snorm|unorm-srgb)$/.test(format)) return 'float';
  return null;
}

/**
 * The main written colour target of a pass: its first written texture that is not external and
 * not depth; else its first written depth texture; else null (writes only buffers / external).
 */
export function mainTarget(
  pass: Pick<GraphPass, 'writes'>,
  decls: ReadonlyMap<string, ResourceDecl>,
): string | null {
  const tex = (pass.writes ?? []).filter((n) => {
    const d = decls.get(n);
    return d?.kind === 'texture' && !d.external;
  });
  const fmt = (n: string) => {
    const d = decls.get(n);
    return d?.kind === 'texture' ? (d.format ?? 'rgba16float') : '';
  };
  return tex.find((n) => !fmt(n).startsWith('depth')) ?? tex[0] ?? null;
}

/** Why a declared resource cannot be snapshot (null: it can). */
export function snapshotRefusal(
  d: ResourceDecl | undefined,
): Exclude<CaptureSkip['reason'], 'budget' | 'no-work' | 'error'> | null {
  if (!d || d.kind === 'buffer') return 'buffer';
  if (d.external) return 'external';
  if (!snapshotSampleKind(d.format ?? 'rgba16float')) return 'format';
  if (d.usage && !d.usage.includes('sampled')) return 'not-sampled';
  return null;
}

export interface SnapshotCandidate {
  pass: string;
  resource: string;
  srcWidth: number;
  srcHeight: number;
  /**
   * T419b: the source region read back (the view's active rect at the texture's scale, anchored
   * at the origin). Absent = the whole texture.
   */
  cropWidth?: number;
  cropHeight?: number;
  /** The pass's main target (its bytes are reserved before any extra target is taken). */
  main: boolean;
  /** Snapshot size and staging bytes. */
  width: number;
  height: number;
  bytes: number;
}

/** A snapshot candidate with its size (`maxHeight` rows at most). */
export function snapshotCandidate(
  c: Pick<
    SnapshotCandidate,
    'pass' | 'resource' | 'srcWidth' | 'srcHeight' | 'main' | 'cropWidth' | 'cropHeight'
  >,
  maxHeight: number = CAPTURE_SNAPSHOT_HEIGHT,
): SnapshotCandidate {
  const s = snapshotSize(c.cropWidth ?? c.srcWidth, c.cropHeight ?? c.srcHeight, maxHeight);
  return { ...c, ...s, bytes: snapshotBytes(s.width, s.height) };
}

/**
 * The memory bound of one capture, decided pass by pass while the frame is recorded: every
 * pass's main target is reserved up front (main targets win over extra targets), an extra target
 * is taken only from what the reservations leave, and a main target whose pass did no GPU work
 * gives its reservation back. `used` never exceeds `max`.
 */
export type SnapshotBudget = { readonly max: number; used: number; reserved: number };

export function createSnapshotBudget(
  candidates: readonly Pick<SnapshotCandidate, 'main' | 'bytes'>[],
  max: number = CAPTURE_MAX_BYTES,
): SnapshotBudget {
  return { max, used: 0, reserved: candidates.reduce((n, c) => n + (c.main ? c.bytes : 0), 0) };
}

/** Take `c` (true) or refuse it for the bound; `skip` = a main target not taken (no GPU work). */
export function takeSnapshotBudget(
  b: SnapshotBudget,
  c: Pick<SnapshotCandidate, 'main' | 'bytes'>,
  skip = false,
): boolean {
  if (c.main) b.reserved -= c.bytes;
  if (skip) return false;
  const limit = c.main ? b.max : b.max - b.reserved;
  if (b.used + c.bytes > limit) return false;
  b.used += c.bytes;
  return true;
}

/** Staging rows (padded) -> tight rgba16float rows. */
export function unpadSnapshot(mapped: ArrayBuffer, width: number, height: number): ArrayBuffer {
  const row = width * SNAPSHOT_BYTES_PER_TEXEL;
  const padded = alignedBytesPerRow(width, SNAPSHOT_BYTES_PER_TEXEL);
  if (row === padded) return mapped.slice(0, row * height);
  const out = new Uint8Array(row * height);
  const src = new Uint8Array(mapped);
  for (let y = 0; y < height; y++) out.set(src.subarray(y * padded, y * padded + row), y * row);
  return out.buffer;
}

// ---- snapshots: GPU ----

const FRAGMENT = 0x2;
const RENDER_ATTACHMENT = 0x10;
const TEX_COPY_SRC = 0x01;
const BUF_MAP_READ = 0x0001;
const BUF_COPY_DST = 0x0008;
const BUF_UNIFORM = 0x0040;

const BLIT_VS = /* wgsl */ `
struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VOut {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var o: VOut;
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2f(p.x, 1.0 - p.y);
  return o;
}
@group(0) @binding(1) var<uniform> crop: vec4f;
fn texel(uv: vec2f, size: vec2u) -> vec2u {
  let s = vec2f(size);
  return vec2u(clamp(floor(uv * s), vec2f(0.0), s - 1.0));
}
`;

/** Nearest downscale: the snapshot keeps raw values (no filtering across texels). */
const BLIT_FLOAT_WGSL = `${BLIT_VS}
@group(0) @binding(0) var src: texture_2d<f32>;
@fragment fn fs(in: VOut) -> @location(0) vec4f {
  return textureLoad(src, texel(in.uv, vec2u(crop.xy)), 0);
}
`;

const BLIT_DEPTH_WGSL = `${BLIT_VS}
@group(0) @binding(0) var src: texture_depth_2d;
@fragment fn fs(in: VOut) -> @location(0) vec4f {
  return vec4f(textureLoad(src, texel(in.uv, vec2u(crop.xy)), 0), 0.0, 0.0, 1.0);
}
`;

export type CaptureBlitter = {
  device: GPUDevice;
  layouts: Record<'float' | 'depth', GPUBindGroupLayout>;
  pipelines: Record<'float' | 'depth', GPURenderPipeline>;
};

const BLITTERS = new WeakMap<GPUDevice, CaptureBlitter>();

const blitLayoutDesc = (kind: 'float' | 'depth'): GPUBindGroupLayoutDescriptor => ({
  label: `capture blit ${kind}`,
  entries: [
    {
      binding: 0,
      visibility: FRAGMENT,
      texture: { sampleType: kind === 'depth' ? 'depth' : 'unfilterable-float' },
    },
    // T419b: the source region (the view's active rect at the texture's scale)
    { binding: 1, visibility: FRAGMENT, buffer: { type: 'uniform' } },
  ],
});

const blitPipelineDesc = (
  device: GPUDevice,
  kind: 'float' | 'depth',
  layout: GPUBindGroupLayout,
  module: GPUShaderModule,
): GPURenderPipelineDescriptor => ({
  label: `capture blit ${kind}`,
  layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
  vertex: { module, entryPoint: 'vs' },
  fragment: { module, entryPoint: 'fs', targets: [{ format: SNAPSHOT_FORMAT }] },
  primitive: { topology: 'triangle-list' },
});

/** The snapshot blit pipelines of a device (created on the first capture, kept). */
export function captureBlitter(device: GPUDevice): CaptureBlitter {
  const known = BLITTERS.get(device);
  if (known) return known;
  const make = (kind: 'float' | 'depth', code: string) => {
    const layout = device.createBindGroupLayout(blitLayoutDesc(kind));
    const module = device.createShaderModule({ label: `capture blit ${kind}`, code });
    return {
      layout,
      pipeline: device.createRenderPipeline(blitPipelineDesc(device, kind, layout, module)),
    };
  };
  const f = make('float', BLIT_FLOAT_WGSL);
  const d = make('depth', BLIT_DEPTH_WGSL);
  const b: CaptureBlitter = {
    device,
    layouts: { float: f.layout, depth: d.layout },
    pipelines: { float: f.pipeline, depth: d.pipeline },
  };
  BLITTERS.set(device, b);
  return b;
}

/**
 * Create the blit pipelines off the frame path (async pipeline creation: their compile must not
 * land on the captured frame). Devices without the async API create them at the first capture.
 * Null = nothing to wait for (already there, or no async API).
 */
export function prepareCaptureBlitter(device: GPUDevice): Promise<void> | null {
  if (BLITTERS.has(device) || typeof device.createRenderPipelineAsync !== 'function') return null;
  return createBlitterAsync(device);
}

async function createBlitterAsync(device: GPUDevice): Promise<void> {
  const make = async (kind: 'float' | 'depth', code: string) => {
    const layout = device.createBindGroupLayout(blitLayoutDesc(kind));
    const module = device.createShaderModule({ label: `capture blit ${kind}`, code });
    const pipeline = await device.createRenderPipelineAsync(
      blitPipelineDesc(device, kind, layout, module),
    );
    return { layout, pipeline };
  };
  const [f, d] = await Promise.all([
    make('float', BLIT_FLOAT_WGSL),
    make('depth', BLIT_DEPTH_WGSL),
  ]);
  if (BLITTERS.has(device)) return;
  BLITTERS.set(device, {
    device,
    layouts: { float: f.layout, depth: d.layout },
    pipelines: { float: f.pipeline, depth: d.pipeline },
  });
}

/** Scratch blit targets of one capture (one per size) + the staging buffers it filled. */
export type SnapshotScratch = {
  readonly textures: Map<string, GPUTexture>;
  readonly buffers: GPUBuffer[];
  /** The blits' source-region uniforms (destroyed with the scratch textures). */
  readonly uniforms?: GPUBuffer[];
};

export function createSnapshotScratch(): SnapshotScratch {
  return { textures: new Map(), buffers: [], uniforms: [] };
}

/**
 * Record the snapshot of `src` (mip 0) into a staging buffer: nearest blit into a shared scratch
 * rgba16float texture of the snapshot size, then copy that into a new MAP_READ buffer. Commands run
 * in encoder order, so the next snapshot of the same size may reuse the scratch texture.
 */
export function encodeSnapshot(
  blit: CaptureBlitter,
  encoder: GPUCommandEncoder,
  scratch: SnapshotScratch,
  src: GPUTexture,
  srcFormat: string,
  size: { width: number; height: number; cropWidth?: number; cropHeight?: number },
): GPUBuffer {
  const kind = snapshotSampleKind(srcFormat);
  if (!kind) throw new Error(`capture: format ${srcFormat} cannot be read`);
  const device = blit.device;
  const key = `${size.width}x${size.height}`;
  let target = scratch.textures.get(key);
  if (!target) {
    target = device.createTexture({
      label: `capture scratch ${key}`,
      size: { width: size.width, height: size.height },
      format: SNAPSHOT_FORMAT,
      usage: RENDER_ATTACHMENT | TEX_COPY_SRC,
    });
    scratch.textures.set(key, target);
  }
  const view = src.createView({
    label: 'capture source',
    dimension: '2d',
    baseMipLevel: 0,
    mipLevelCount: 1,
    baseArrayLayer: 0,
    arrayLayerCount: 1,
    ...(kind === 'depth' ? { aspect: 'depth-only' as const } : {}),
  });
  // T419b: only the active rect of the source (default: the whole mip 0)
  const crop = device.createBuffer({
    label: 'capture crop',
    size: 16,
    usage: BUF_UNIFORM | BUF_COPY_DST,
  });
  scratch.uniforms?.push(crop);
  device.queue.writeBuffer(
    crop,
    0,
    new Float32Array([size.cropWidth ?? src.width, size.cropHeight ?? src.height, 0, 0]),
  );
  const bindGroup = device.createBindGroup({
    layout: blit.layouts[kind],
    entries: [
      { binding: 0, resource: view },
      { binding: 1, resource: { buffer: crop } },
    ],
  });
  const pass = encoder.beginRenderPass({
    label: 'capture snapshot',
    colorAttachments: [
      { view: target.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] },
    ],
  });
  pass.setPipeline(blit.pipelines[kind]);
  pass.setBindGroup(0, bindGroup);
  pass.draw(3);
  pass.end();
  const bytesPerRow = alignedBytesPerRow(size.width, SNAPSHOT_BYTES_PER_TEXEL);
  const buffer = device.createBuffer({
    label: 'capture snapshot',
    size: bytesPerRow * size.height,
    usage: BUF_MAP_READ | BUF_COPY_DST,
  });
  scratch.buffers.push(buffer);
  encoder.copyTextureToBuffer(
    { texture: target },
    { buffer, bytesPerRow, rowsPerImage: size.height },
    { width: size.width, height: size.height },
  );
  return buffer;
}

/** After the submit: the scratch textures are no longer needed by the CPU side. */
export function releaseSnapshotTextures(scratch: SnapshotScratch): void {
  for (const t of scratch.textures.values()) t.destroy();
  scratch.textures.clear();
  if (scratch.uniforms) for (const b of scratch.uniforms.splice(0)) b.destroy();
}

/** Map one staging buffer and return its tight rows (the buffer is destroyed). */
export async function readSnapshotBuffer(
  buffer: GPUBuffer,
  width: number,
  height: number,
): Promise<ArrayBuffer> {
  try {
    await buffer.mapAsync(BUF_MAP_READ);
    return unpadSnapshot(buffer.getMappedRange(), width, height);
  } finally {
    try {
      buffer.unmap();
    } catch {
      // never mapped (device lost)
    }
    buffer.destroy();
  }
}
