import { describe, expect, it } from 'vitest';
import { acquireWebGPU } from './webgpu-smoke';

describe('acquireWebGPU', () => {
  it('fails gracefully when navigator.gpu is missing', async () => {
    const r = await acquireWebGPU(undefined);
    expect(r.ok).toBe(false);
  });
  it('fails when no adapter', async () => {
    const r = await acquireWebGPU({ requestAdapter: async () => null } as unknown as GPU);
    expect(r).toEqual({ ok: false, reason: 'no adapter' });
  });
  it('succeeds with adapter and device', async () => {
    const gpu = {
      requestAdapter: async () => ({ requestDevice: async () => ({}) }),
    } as unknown as GPU;
    expect((await acquireWebGPU(gpu)).ok).toBe(true);
  });
});
