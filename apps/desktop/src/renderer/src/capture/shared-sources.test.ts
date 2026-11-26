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

  it('a closed source is not handed out again; the next one re-requests the frame port', async () => {
    const requestFramePort = vi.fn();
    vi.stubGlobal('window', {
      api: { capture: { requestFramePort } },
      addEventListener() {},
      removeEventListener() {},
    });
    const m = await import('./shared-sources');
    const a = m.getCaptureSource('live')!;
    const other = m.getCaptureSource('recorded')!;
    expect(requestFramePort).toHaveBeenCalledTimes(1);
    a.close();
    other.close(); // last hub listener leaves
    const b = m.getCaptureSource('live')!;
    expect(b).not.toBe(a);
    expect(requestFramePort).toHaveBeenCalledTimes(2);
  });
});
