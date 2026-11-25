export type SmokeResult = { ok: true; device: GPUDevice } | { ok: false; reason: string };

/** Request a WebGPU adapter and device. Pure of globals so it can be tested. */
export async function acquireWebGPU(gpu: GPU | undefined): Promise<SmokeResult> {
  if (!gpu) return { ok: false, reason: 'navigator.gpu unavailable' };
  try {
    const adapter = await gpu.requestAdapter();
    if (!adapter) return { ok: false, reason: 'no adapter' };
    const device = await adapter.requestDevice();
    return { ok: true, device };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}
