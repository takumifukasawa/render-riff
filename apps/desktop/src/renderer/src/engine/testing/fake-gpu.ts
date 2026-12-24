// Test-only fakes for the Engine (a minimal WebGPU and a manual rAF). Imported by
// vitest files only, never by app code.
import { vi } from 'vitest';

/** Minimal fake WebGPU: records calls, pipelines remember their shader code. */
export function fakeGpu() {
  // One `lost` promise per device: after a loss the host asks the adapter for a NEW device (T410).
  const losers: Array<(info: GPUDeviceLostInfo) => void> = [];
  const pipelineGate = new Map<string, Promise<void>>();
  const computeSetPipeline: unknown[] = [];
  const computeSetBindGroup: unknown[] = [];
  const draws: number[] = [];
  const renderPasses: GPURenderPassDescriptor[] = [];
  /** u32 word a mapped buffer returns, by label (default 0); R416 re-seed flag readback. */
  const mappedWord = new Map<string, number>();
  const texture = (d: {
    label?: string;
    format: GPUTextureFormat;
    width: number;
    height: number;
  }) => ({
    ...d,
    mipLevelCount: 1,
    createView: () => ({ label: d.label }),
    destroy: vi.fn(),
  });
  const textures: ReturnType<typeof texture>[] = [];
  const makeDevice = () => {
    let lose: (info: GPUDeviceLostInfo) => void = () => {};
    const lost = new Promise<GPUDeviceLostInfo>((r) => (lose = r));
    losers.push(lose);
    return buildDevice(lost);
  };
  const buildDevice = (lost: Promise<GPUDeviceLostInfo>) => ({
    lost,
    features: new Set<string>(),
    limits: { maxTextureDimension2D: 8192 },
    queue: {
      writeBuffer: vi.fn(),
      writeTexture: vi.fn(),
      submit: vi.fn(),
      onSubmittedWorkDone: vi.fn(() => new Promise<void>(() => {})),
    },
    createTexture: vi.fn((d: GPUTextureDescriptor) => {
      const size = d.size as GPUExtent3DDict;
      const t = texture({
        label: d.label,
        format: d.format,
        width: size.width,
        height: size.height ?? 1,
      });
      textures.push(t);
      return t;
    }),
    createSampler: vi.fn((d?: GPUSamplerDescriptor) => ({ kind: 'sampler', d })),
    createRenderPipeline: vi.fn((d: GPURenderPipelineDescriptor) => ({
      kind: 'render',
      code: (d.vertex.module as unknown as { code: string }).code,
      layout: d.layout,
    })),
    addEventListener: vi.fn(),
    destroy: vi.fn(),
    createBuffer: vi.fn((d: GPUBufferDescriptor) => ({
      size: d.size,
      usage: d.usage,
      label: d.label,
      destroy: vi.fn(),
      mapAsync: vi.fn(async () => {}),
      getMappedRange: () => {
        const b = new Uint32Array(Math.max(1, Math.ceil(d.size / 4)));
        b[0] = mappedWord.get(d.label ?? '') ?? 0;
        return b.buffer;
      },
      unmap: vi.fn(),
    })),
    createBindGroupLayout: vi.fn((d: GPUBindGroupLayoutDescriptor) => ({ kind: 'bgl', d })),
    createPipelineLayout: vi.fn((d: GPUPipelineLayoutDescriptor) => ({ kind: 'pl', d })),
    createBindGroup: vi.fn((d: GPUBindGroupDescriptor) => ({ kind: 'bg', d })),
    createShaderModule: vi.fn((d: GPUShaderModuleDescriptor) => ({
      code: d.code,
      getCompilationInfo: async () => ({
        messages: d.code.includes('BROKEN')
          ? [{ type: 'error', message: 'bad', lineNum: 1, linePos: 1, offset: 0, length: 6 }]
          : [],
      }),
    })),
    createComputePipelineAsync: vi.fn(async (d: GPUComputePipelineDescriptor) => {
      const code = (d.compute.module as unknown as { code: string }).code;
      await pipelineGate.get(code);
      return { kind: 'compute', code, layout: d.layout };
    }),
    createRenderPipelineAsync: vi.fn(async (d: GPURenderPipelineDescriptor) => ({
      kind: 'render',
      code: (d.vertex.module as unknown as { code: string }).code,
      layout: d.layout,
    })),
    pushErrorScope: vi.fn(),
    popErrorScope: vi.fn(async () => null),
    createCommandEncoder: vi.fn(() => ({
      beginComputePass: () => ({
        setPipeline: (p: unknown) => computeSetPipeline.push(p),
        setBindGroup: (_i: number, g: unknown) => computeSetBindGroup.push(g),
        dispatchWorkgroups: vi.fn(),
        dispatchWorkgroupsIndirect: vi.fn(),
        end: vi.fn(),
      }),
      beginRenderPass: (d: GPURenderPassDescriptor) => (
        renderPasses.push(d),
        {
          setViewport: vi.fn(),
          setScissorRect: vi.fn(),
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw: (n: number) => draws.push(n),
          end: vi.fn(),
        }
      ),
      copyBufferToBuffer: vi.fn(),
      copyTextureToTexture: vi.fn(),
      clearBuffer: vi.fn(),
      writeTimestamp: vi.fn(),
      resolveQuerySet: vi.fn(),
      finish: () => ({}),
    })),
  });
  const devices: ReturnType<typeof makeDevice>[] = [];
  const device = makeDevice();
  devices.push(device);
  /** The first request gets `device`; every later one (recovery) a fresh device. */
  const adapter = {
    requestDevice: vi.fn(async () => {
      if (adapter.requestDevice.mock.calls.length === 1) return device;
      const d = makeDevice();
      devices.push(d);
      return d;
    }),
  };
  const gpu = {
    requestAdapter: vi.fn(async () => adapter),
    getPreferredCanvasFormat: () => 'bgra8unorm',
  };
  const canvas = {
    clientWidth: 320,
    clientHeight: 200,
    width: 0,
    height: 0,
    getContext: vi.fn(() => context),
  };
  // The canvas texture follows the canvas size (a new object per frame, as in WebGPU).
  const context = {
    configure: vi.fn(),
    getCurrentTexture: () =>
      texture({
        label: 'canvas',
        format: 'bgra8unorm',
        width: canvas.width,
        height: canvas.height,
      }),
  };
  return {
    gpu: gpu as unknown as GPU,
    rawGpu: gpu,
    device,
    adapter,
    context,
    canvas: canvas as unknown as HTMLCanvasElement,
    rawCanvas: canvas,
    /** Every device acquired so far (the recovery's new devices follow the first). */
    devices,
    /** Lose the newest device. */
    lose: (reason: GPUDeviceLostReason = 'unknown') =>
      losers[losers.length - 1]!({ reason, message: 'gone' } as GPUDeviceLostInfo),
    /** Block pipeline creation for `code` until the returned function is called. */
    gate(code: string) {
      let open = () => {};
      pipelineGate.set(code, new Promise<void>((r) => (open = r)));
      return open;
    },
    computeSetPipeline,
    computeSetBindGroup,
    /** Vertex counts of every draw (the host's `present` blit draws 3). */
    draws,
    /** Every render pass descriptor, in encode order (labels, attachments, clear values). */
    renderPasses,
    /** Textures the graph allocated (render targets). */
    textures,
    /** Set the u32 a mapped buffer with this label returns (default 0). */
    setMapped: (label: string, word: number) => void mappedWord.set(label, word),
  };
}

/** Manual rAF: `tick()` runs the pending frame callbacks. */
export function fakeFrames() {
  let next = 1;
  const pending = new Map<number, FrameRequestCallback>();
  let t = 0;
  return {
    requestFrame: (cb: FrameRequestCallback) => {
      const h = next++;
      pending.set(h, cb);
      return h;
    },
    cancelFrame: (h: number) => void pending.delete(h),
    get pendingCount() {
      return pending.size;
    },
    tick() {
      t += 16;
      const cbs = [...pending.values()];
      pending.clear();
      for (const cb of cbs) cb(t);
    },
  };
}
