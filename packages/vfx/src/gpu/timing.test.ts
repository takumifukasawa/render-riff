import { describe, expect, it, vi } from 'vitest';

vi.stubGlobal('GPUBufferUsage', { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, QUERY_RESOLVE: 512 });
vi.stubGlobal('GPUMapMode', { READ: 1 });

import { LaneTimer } from './timing';

describe('LaneTimer dispose guard (F301-5)', () => {
  it('a map that resolves after dispose() does not touch the destroyed buffer', async () => {
    let resolveMap!: () => void;
    const read = {
      mapAsync: () => new Promise<void>((r) => (resolveMap = r)),
      getMappedRange: vi.fn(() => {
        throw new Error('destroyed');
      }),
      unmap: vi.fn(),
      destroy: vi.fn(),
    };
    const dev = {
      features: new Set(['timestamp-query']),
      createQuerySet: () => ({ destroy() {} }),
      createBuffer: (d: { usage: number }) => (d.usage & 1 ? read : { destroy() {} }),
    } as unknown as GPUDevice;
    const t = new LaneTimer(dev, 'x');
    const enc = { resolveQuerySet() {}, copyBufferToBuffer() {} } as unknown as GPUCommandEncoder;
    t.afterPass(enc, true);
    t.afterSubmit();
    t.dispose();
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    resolveMap();
    await new Promise((r) => setTimeout(r, 5));
    process.off('unhandledRejection', unhandled);
    expect(read.getMappedRange).not.toHaveBeenCalled();
    expect(unhandled).not.toHaveBeenCalled();
  });
});
