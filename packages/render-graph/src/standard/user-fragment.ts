/**
 * A user fragment pipeline (T409, decision 0011 #8): the WGSL naga produced from a
 * `fragmentGrade` / `fragmentFull` template (fragment-contract.ts) built into a render pipeline
 * on the host device, with the apply-controller's revision protocol:
 *
 * - `supersede(rev)` is called when a revision is issued, `apply(wgsl, rev)` when its WGSL is
 *   ready; the pipeline is built (`buildPipeline`: compilation info + pipeline, errors as data),
 *   staged only if `rev` is still the latest, and swapped in at the next frame boundary (`swap()`,
 *   called from the owning pass's `prepareFrame`). A failing latest revision is never staged:
 *   the last good pipeline keeps drawing (`current()`).
 * - the result has the shape of the Engine's `ApplyResult`, so `createApplyController` takes
 *   `apply` as its `applyCompute` unchanged.
 *
 * `drawUserFragment` records the full-screen draw with the contract's bind group. Plain data +
 * functions.
 */
import { setActiveViewport, type Size } from './active';
import {
  buildPipeline,
  type BuildTimings,
  type PipelineError,
  type ShaderMessage,
  createRevisionSlot,
  supersedeRevision,
  acceptRevision,
  isLatestRevision,
  stageRevision,
  swapRevisionSlot,
  revisionSlotCurrent,
  clearRevisionSlot,
} from '@render-riff/gpu-pass';
import {
  FRAGMENT_CAPTURE_BINDING,
  FRAGMENT_DEPTH_BINDING,
  FRAGMENT_ENTRY,
  FRAGMENT_FRAME_BINDING,
  FRAGMENT_PREV_BINDING,
  FRAGMENT_SAMPLER_BINDING,
  FRAGMENT_SCENE_BINDING,
  FRAGMENT_VERTEX_ENTRY,
  FRAGMENT_VERTEX_WGSL,
} from './fragment-contract';

const FRAGMENT = 2;
const TEX_BINDING_COPY_DST = 0x04 | 0x02; // TEXTURE_BINDING | COPY_DST

/**
 * The failure an apply reports when the host device was lost before (or while) it was built: the
 * pipeline would belong to the dead device and never draw (R401). The host rebuilds the last good
 * sources on the new device; the edit has to be applied again.
 */
export const USER_FRAGMENT_RECOVERING_MESSAGE =
  'GPU device lost, recovering: apply again once the picture is back';

/** User fragments write to this format (every target of the post chain / scene). */
export const USER_FRAGMENT_FORMAT: GPUTextureFormat = 'rgba16float';

export interface FragmentApplyResult {
  kind: 'render';
  revision: number;
  status: 'applied' | 'failed' | 'stale' | 'disposed';
  messages: ShaderMessage[];
  pipelineError: PipelineError | null;
  timings: BuildTimings & { firstFrameAt: number | null };
  deviceLost: null;
}

export interface UserFragment {
  readonly label: string;
  /** Build + stage `wgsl` for `revision` (resolves when it was swapped in, failed or went stale). */
  apply(wgsl: string, revision: number): Promise<FragmentApplyResult>;
  /** A newer revision was issued upstream (before it compiles). */
  supersede(revision: number): void;
  /** Frame boundary: swap the staged pipeline in (resolves its apply). */
  swap(): void;
  /** The last good pipeline on `device` (null = none yet: the owner draws its default). */
  current(device: GPUDevice): GPURenderPipeline | null;
  /** Revision of `current()` (null = none). */
  revision(): number | null;
  dispose(): void;
}

export interface UserFragmentOptions {
  label: string;
  /** The host device now (null before it exists / after loss). */
  device: () => GPUDevice | null;
  /** Resolves the device once it exists (apply before the device was acquired waits for it). */
  acquire: () => Promise<GPUDevice>;
  now?: () => number;
  /**
   * Builds the pipeline from the compiled fragment module (T414: the `surface()` slot draws
   * meshes into the G-buffer, not a full-screen triangle). Default: the full-screen contract
   * (library vertex shader, bind group 0 of fragment-contract.ts, one `rgba16float` target).
   * `wgsl`: the module's text (M4T: its bindings tell the pipeline layout).
   */
  build?: (
    device: GPUDevice,
    fragment: GPUShaderModule,
    wgsl: string,
  ) => Promise<GPURenderPipeline>;
}

interface Shared {
  layout: GPUBindGroupLayout;
  pipelineLayout: GPUPipelineLayout;
  vertex: GPUShaderModule;
  sampler: GPUSampler;
  /** 1x1 zero textures standing in for capture / previous frame when none is bound. */
  color: GPUTextureView;
  depth: GPUTextureView;
}

const shared = new WeakMap<GPUDevice, Shared>();

/** Per-device objects every user fragment pass shares (layout, vertex module, sampler, dummies). */
export function fragmentShared(device: GPUDevice): Shared {
  let s = shared.get(device);
  if (s) return s;
  const tex = (format: GPUTextureFormat, label: string) =>
    device
      .createTexture({
        label,
        size: { width: 1, height: 1 },
        format,
        usage: TEX_BINDING_COPY_DST,
      })
      .createView();
  const layout = device.createBindGroupLayout({
    label: 'user fragment',
    entries: [
      { binding: FRAGMENT_FRAME_BINDING, visibility: FRAGMENT, buffer: { type: 'uniform' } },
      { binding: FRAGMENT_PREV_BINDING, visibility: FRAGMENT, texture: { sampleType: 'float' } },
      {
        binding: FRAGMENT_CAPTURE_BINDING,
        visibility: FRAGMENT,
        texture: { sampleType: 'float' },
      },
      {
        binding: FRAGMENT_DEPTH_BINDING,
        visibility: FRAGMENT,
        texture: { sampleType: 'unfilterable-float' },
      },
      { binding: FRAGMENT_SAMPLER_BINDING, visibility: FRAGMENT, sampler: { type: 'filtering' } },
      { binding: FRAGMENT_SCENE_BINDING, visibility: FRAGMENT, texture: { sampleType: 'float' } },
    ],
  });
  s = {
    layout,
    pipelineLayout: device.createPipelineLayout({
      label: 'user fragment',
      bindGroupLayouts: [layout],
    }),
    vertex: device.createShaderModule({ label: 'user fragment vs', code: FRAGMENT_VERTEX_WGSL }),
    sampler: device.createSampler({
      label: 'user fragment',
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    }),
    color: tex('rgba16float', 'user fragment zero'),
    depth: tex('r32float', 'user fragment zero depth'),
  };
  shared.set(device, s);
  return s;
}

/** The default pipeline of a user fragment: full screen, `fragmentShared` layout, rgba16float. */
export function buildUserFragmentPipeline(
  device: GPUDevice,
  module: GPUShaderModule,
  label: string,
): Promise<GPURenderPipeline> {
  const shared = fragmentShared(device);
  return device.createRenderPipelineAsync({
    label,
    layout: shared.pipelineLayout,
    vertex: { module: shared.vertex, entryPoint: FRAGMENT_VERTEX_ENTRY },
    fragment: {
      module,
      entryPoint: FRAGMENT_ENTRY,
      targets: [{ format: USER_FRAGMENT_FORMAT }],
    },
    primitive: { topology: 'triangle-list' },
  });
}

export function createUserFragment(o: UserFragmentOptions): UserFragment {
  const now = o.now ?? (() => performance.now());
  /** Each pipeline with its device: a staged one may be newer than the device of the live one. */
  const slot = createRevisionSlot<{ pipeline: GPURenderPipeline; device: GPUDevice }>();
  type Settled = 'applied' | 'stale' | 'failed';
  const waiters = new Map<number, (status: Settled, firstFrameAt: number | null) => void>();
  let disposed = false;

  const resolve = (rev: number, status: Settled, at: number | null) => {
    const w = waiters.get(rev);
    if (!w) return;
    waiters.delete(rev);
    w(status, at);
  };

  const result = (
    revision: number,
    status: FragmentApplyResult['status'],
    extra: Partial<Pick<FragmentApplyResult, 'messages' | 'pipelineError' | 'timings'>> = {},
  ): FragmentApplyResult => ({
    kind: 'render',
    revision,
    status,
    messages: [],
    pipelineError: null,
    timings: { moduleMs: 0, compilationInfoMs: 0, pipelineMs: 0, firstFrameAt: null },
    deviceLost: null,
    ...extra,
  });

  return {
    label: o.label,
    supersede(revision) {
      const { superseded, dropped } = supersedeRevision(slot, revision);
      if (superseded && dropped?.revision != null) resolve(dropped.revision, 'stale', null);
    },
    async apply(wgsl, revision) {
      if (disposed) return result(revision, 'disposed');
      // accept synchronously so call order defines "latest"
      const { accepted, dropped } = acceptRevision(slot, revision);
      if (!accepted) return result(revision, 'stale');
      if (dropped?.revision != null) resolve(dropped.revision, 'stale', null);
      let device: GPUDevice;
      try {
        device = o.device() ?? (await o.acquire());
      } catch (e) {
        return result(revision, 'failed', {
          pipelineError: { kind: 'pipeline', message: `no GPU device: ${String(e)}` },
        });
      }
      if (disposed) return result(revision, 'disposed');
      // `acquire` hands out the lost device while the host recovers (device() is null then):
      // never build on it
      const lostError: PipelineError = {
        kind: 'pipeline',
        message: USER_FRAGMENT_RECOVERING_MESSAGE,
      };
      if (o.device() !== device) return result(revision, 'failed', { pipelineError: lostError });
      const built = await buildPipeline(
        device,
        wgsl,
        (m) => o.build?.(device, m, wgsl) ?? buildUserFragmentPipeline(device, m, o.label),
        now,
      );
      const fields = {
        messages: built.messages,
        pipelineError: built.ok ? null : built.pipelineError,
        timings: { ...built.timings, firstFrameAt: null as number | null },
      };
      if (disposed) return result(revision, 'disposed', fields);
      if (!isLatestRevision(slot, revision)) return result(revision, 'stale', fields);
      if (!built.ok) return result(revision, 'failed', fields);
      if (o.device() !== device)
        return result(revision, 'failed', { ...fields, pipelineError: lostError });
      return new Promise<FragmentApplyResult>((done) => {
        waiters.set(revision, (status, at) =>
          done(
            result(revision, status, {
              ...fields,
              ...(status === 'failed' ? { pipelineError: lostError } : {}),
              timings: { ...fields.timings, firstFrameAt: at },
            }),
          ),
        );
        stageRevision(slot, revision, { pipeline: built.pipeline, device });
      });
    },
    swap() {
      const e = swapRevisionSlot(slot);
      // staged on a device lost before this frame: it never draws (current() ignores it)
      if (e?.revision != null)
        resolve(e.revision, e.value.device === o.device() ? 'applied' : 'failed', now());
    },
    current(device) {
      const live = revisionSlotCurrent(slot)?.value;
      return live?.device === device ? live.pipeline : null;
    },
    revision() {
      return revisionSlotCurrent(slot)?.revision ?? null;
    },
    dispose() {
      disposed = true;
      clearRevisionSlot(slot);
      for (const rev of [...waiters.keys()]) resolve(rev, 'stale', null);
    },
  };
}

export interface FragmentDraw {
  device: GPUDevice;
  encoder: GPUCommandEncoder;
  label: string;
  pipeline: GPURenderPipeline;
  /** Frame uniform buffer (`FRAGMENT_FRAME_BYTES`, 192 B). */
  frame: GPUBuffer;
  scene: GPUTextureView;
  /** Previous frame of this pass; absent = a 1x1 zero texture. */
  prev?: GPUTextureView | null;
  capture?: GPUTextureView | null;
  depth?: GPUTextureView | null;
  target: GPUTextureView;
  /** T419b: draw only into this origin-anchored rect (the view's active rect). Absent = all. */
  viewport?: Size;
}

type FragmentGroup = {
  readonly scene: GPUTextureView;
  readonly prev: GPUTextureView;
  readonly capture: GPUTextureView;
  readonly depth: GPUTextureView;
  readonly group: GPUBindGroup;
};

/**
 * The bind group of the last draw with a frame uniform. A pass has one such buffer per view, so an
 * entry lives as long as the pass keeps the view, and is made again when a texture of it changes.
 */
const groups = new WeakMap<GPUBuffer, FragmentGroup>();

function fragmentGroup(d: FragmentDraw, s: Shared): GPUBindGroup {
  const { scene } = d;
  const prev = d.prev ?? s.color;
  const capture = d.capture ?? s.color;
  const depth = d.depth ?? s.depth;
  const have = groups.get(d.frame);
  if (
    have &&
    have.scene === scene &&
    have.prev === prev &&
    have.capture === capture &&
    have.depth === depth
  )
    return have.group;
  const group = d.device.createBindGroup({
    label: d.label,
    layout: s.layout,
    entries: [
      { binding: FRAGMENT_FRAME_BINDING, resource: { buffer: d.frame } },
      { binding: FRAGMENT_PREV_BINDING, resource: prev },
      { binding: FRAGMENT_CAPTURE_BINDING, resource: capture },
      { binding: FRAGMENT_DEPTH_BINDING, resource: depth },
      { binding: FRAGMENT_SAMPLER_BINDING, resource: s.sampler },
      { binding: FRAGMENT_SCENE_BINDING, resource: scene },
    ],
  });
  groups.set(d.frame, { scene, prev, capture, depth, group });
  return group;
}

/** One full-screen draw of a user fragment into `target` (cleared first). */
export function drawUserFragment(d: FragmentDraw): void {
  const group = fragmentGroup(d, fragmentShared(d.device));
  const pass = d.encoder.beginRenderPass({
    label: d.label,
    colorAttachments: [{ view: d.target, loadOp: 'clear', storeOp: 'store' }],
  });
  if (d.viewport) setActiveViewport(pass, d.viewport);
  pass.setPipeline(d.pipeline);
  pass.setBindGroup(0, group);
  pass.draw(3);
  pass.end();
}
