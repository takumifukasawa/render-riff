/**
 * Minimal fake WebGPU objects for the package's vitest suites (Node has no GPU). Records the calls
 * the graph makes; not exported from the package entry.
 */

export interface FakeLog {
  calls: string[];
  /** T419b: `setViewport` / `setScissorRect` of render passes (`viewport WxH` / `scissor WxH`). */
  viewports?: string[];
}

export function fakeTexture(
  desc: { label?: string; format: GPUTextureFormat; width: number; height: number; mips?: number },
  log: FakeLog,
): GPUTexture {
  let views = 0;
  return {
    label: desc.label ?? '',
    format: desc.format,
    width: desc.width,
    height: desc.height,
    mipLevelCount: desc.mips ?? 1,
    createView: (d?: GPUTextureViewDescriptor) =>
      ({ label: `${desc.label}#view${views++}:${d?.baseMipLevel ?? 'all'}` }) as GPUTextureView,
    destroy: () => log.calls.push(`destroy ${desc.label}`),
  } as unknown as GPUTexture;
}

export function fakeDevice(features: string[] = []): GPUDevice & { log: FakeLog } {
  const log: FakeLog = { calls: [] };
  let pendingDone: Array<() => void> = [];
  const device = {
    log,
    features: new Set(features),
    createTexture(d: GPUTextureDescriptor) {
      const size = d.size as GPUExtent3DDict;
      log.calls.push(`createTexture ${d.label} ${size.width}x${size.height ?? 1} ${d.format}`);
      return fakeTexture(
        {
          label: d.label,
          format: d.format,
          width: size.width,
          height: size.height ?? 1,
          mips: d.mipLevelCount,
        },
        log,
      );
    },
    createBuffer(d: GPUBufferDescriptor) {
      log.calls.push(`createBuffer ${d.label} ${d.size}`);
      return {
        label: d.label,
        size: d.size,
        usage: d.usage,
        destroy: () => log.calls.push(`destroy ${d.label}`),
        mapAsync: () => Promise.resolve(),
        getMappedRange: () => new ArrayBuffer(d.size),
        unmap: () => {},
      } as unknown as GPUBuffer;
    },
    createQuerySet(d: GPUQuerySetDescriptor) {
      log.calls.push(`createQuerySet ${d.count}`);
      return { count: d.count, destroy: () => {} } as unknown as GPUQuerySet;
    },
    createCommandEncoder: () => fakeEncoder(log),
    createShaderModule: (d: GPUShaderModuleDescriptor) => ({ label: d.label, code: d.code }),
    createBindGroupLayout: (d: GPUBindGroupLayoutDescriptor) => ({ label: d.label }),
    createPipelineLayout: (d: GPUPipelineLayoutDescriptor) => ({ label: d.label }),
    createRenderPipeline(d: GPURenderPipelineDescriptor) {
      log.calls.push(`createRenderPipeline ${d.label}`);
      return { label: d.label };
    },
    createComputePipeline(d: GPUComputePipelineDescriptor) {
      log.calls.push(`createComputePipeline ${d.label}`);
      return { label: d.label };
    },
    createBindGroup: (d: GPUBindGroupDescriptor) => ({ label: d.label, entries: d.entries }),
    createSampler: (d?: GPUSamplerDescriptor) => ({ label: d?.label }),
    queue: {
      /** Every writeBuffer: [buffer label, bytes copied]. */
      writes: [] as Array<[string, ArrayBuffer]>,
      writeBuffer(b: GPUBuffer, _offset: number, data: BufferSource) {
        const bytes = ArrayBuffer.isView(data)
          ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
          : data.slice(0);
        device.queue.writes.push([b.label, bytes as ArrayBuffer]);
      },
      writeTexture: () => log.calls.push('writeTexture'),
      submit: () => log.calls.push('submit'),
      onSubmittedWorkDone: () =>
        new Promise<undefined>((r) => pendingDone.push(() => r(undefined))),
      /** Test hook: resolve every pending onSubmittedWorkDone. */
      flushDone() {
        const p = pendingDone;
        pendingDone = [];
        for (const f of p) f();
      },
    },
  };
  return device as unknown as GPUDevice & { log: FakeLog };
}

export function fakeEncoder(log: FakeLog = { calls: [] }): GPUCommandEncoder & { log: FakeLog } {
  const pass = (kind: string, label?: string) => {
    log.calls.push(`${kind} ${label ?? ''}`.trim());
    return {
      end: () => {},
      setPipeline: () => {},
      setBindGroup: () => {},
      setViewport: (_x: number, _y: number, w: number, h: number) =>
        (log.viewports ??= []).push(`viewport ${w}x${h}`),
      setScissorRect: (_x: number, _y: number, w: number, h: number) =>
        (log.viewports ??= []).push(`scissor ${w}x${h}`),
      draw: (v: number, i = 1) => log.calls.push(`draw ${v}x${i}`),
      drawIndexed: (v: number, i = 1) => log.calls.push(`drawIndexed ${v}x${i}`),
      drawIndirect: () => log.calls.push('drawIndirect'),
      drawIndexedIndirect: () => log.calls.push('drawIndexedIndirect'),
      executeBundles: (b: unknown[]) => log.calls.push(`bundles ${b.length}`),
      dispatchWorkgroupsIndirect: () => log.calls.push('dispatchIndirect'),
      dispatchWorkgroups: (x: number, y = 1, z = 1) => log.calls.push(`dispatch ${x}x${y}x${z}`),
    };
  };
  return {
    log,
    beginRenderPass: (d: GPURenderPassDescriptor) => pass('render', d.label),
    beginComputePass: (d?: GPUComputePassDescriptor) => pass('compute', d?.label),
    resolveQuerySet: () => log.calls.push('resolveQuerySet'),
    copyBufferToBuffer: () => log.calls.push('copyBufferToBuffer'),
    copyTextureToTexture: (
      src: GPUTexelCopyTextureInfo,
      dst: GPUTexelCopyTextureInfo,
      size: GPUExtent3DDict,
    ) =>
      log.calls.push(
        `copyTextureToTexture ${src.texture.label} -> ${dst.texture.label} ${size.width}x${size.height ?? 1}`,
      ),
    copyTextureToBuffer: (
      src: GPUTexelCopyTextureInfo,
      _dst: GPUTexelCopyBufferInfo,
      size: GPUExtent3DDict,
    ) =>
      log.calls.push(`copyTextureToBuffer ${src.texture.label} ${size.width}x${size.height ?? 1}`),
    finish: () => ({}) as GPUCommandBuffer,
  } as unknown as GPUCommandEncoder & { log: FakeLog };
}
