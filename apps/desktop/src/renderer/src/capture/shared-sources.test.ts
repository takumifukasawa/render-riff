import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('shared sources', () => {
  it('returns null without the preload API', async () => {
    vi.stubGlobal('window', { addEventListener() {} });
    const m = await import('./shared-sources');
    expect(m.getCaptureSource('live')).toBeNull();
  });

  it('shares one hub: one requestFramePort for live + recorded, sources cached per kind', async () => {
    const requestFramePort = vi.fn();
    vi.stubGlobal('window', {
      api: { capture: { requestFramePort } },
      addEventListener() {},
      removeEventListener() {},
    });
    const m = await import('./shared-sources');
    const live = m.getCaptureSource('live')!;
    const rec = m.getCaptureSource('recorded')!;
    expect(m.getCaptureSource('live')).toBe(live);
    expect([live.kind, rec.kind]).toEqual(['live', 'recorded']);
    expect(requestFramePort).toHaveBeenCalledTimes(1);
  });
});
