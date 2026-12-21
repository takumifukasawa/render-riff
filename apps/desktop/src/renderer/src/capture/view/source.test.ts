import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('debug view source', () => {
  it('debug view + controls + live + recorded share one requestFramePort', async () => {
    const requestFramePort = vi.fn();
    vi.stubGlobal('window', {
      api: { capture: { requestFramePort } },
      addEventListener() {},
      removeEventListener() {},
    });
    const shared = await import('../shared-sources');
    const m = await import('./source');
    shared.getCaptureSource('live'); // e.g. the iPhone panel
    const view = m.getDebugSource()!;
    expect(m.getDebugSource()).toBe(view);
    const got: string[] = [];
    const off = view.onFrame((f) => got.push(f.source));
    off();
    expect(requestFramePort).toHaveBeenCalledTimes(1);
  });

  it('is null without the preload API', async () => {
    vi.stubGlobal('window', { addEventListener() {} });
    const m = await import('./source');
    expect(m.getDebugSource()).toBeNull();
  });
});
