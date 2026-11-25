import { acquireWebGPU } from '../../shared/webgpu-smoke';

export async function initWebGPUSmoke(): Promise<void> {
  const r = await acquireWebGPU(navigator.gpu);
  if (r.ok) console.log('[webgpu-smoke] adapter and device acquired');
  else console.error(`[webgpu-smoke] failed: ${r.reason}`);
}
