import { describe, expect, it, vi } from 'vitest';
import { moveRenamedDoc } from './rename-docs';

const client = (connected: boolean, request = vi.fn(async () => ({ steps: true }))) => ({
  connected: () => connected,
  request: request as never,
  asked: request,
});

describe('moveRenamedDoc (M4R)', () => {
  it('asks the output for material and post files only, and only when there is one', async () => {
    const c = client(true);
    const material = { from: 'materials/a.material.json', to: 'materials/b.material.json' };
    const post = { from: 'post/a.post.json', to: 'post/b.post.json' };
    for (const item of [material, post, { from: 'sdf/a.glsl', to: 'sdf/b.glsl' }])
      await moveRenamedDoc(item, c, vi.fn());
    expect(c.asked.mock.calls).toEqual([
      ['doc.rename', material],
      ['doc.rename', post],
    ]);
    const off = client(false);
    await moveRenamedDoc(material, off, vi.fn());
    expect(off.asked).not.toHaveBeenCalled();
  });

  it('M4U: also for an image a material can name', async () => {
    const c = client(true);
    const item = { from: 'textures/a.png', to: 'textures/b.png' };
    await moveRenamedDoc(item, c, vi.fn());
    await moveRenamedDoc({ from: 'luts/a.png', to: 'luts/b.png' }, c, vi.fn());
    expect(c.asked.mock.calls).toEqual([['doc.rename', item]]);
  });

  it('a request that fails is said, not thrown', async () => {
    const failed = vi.fn();
    const c = client(
      true,
      vi.fn(() => Promise.reject(new Error('gone'))),
    );
    const item = { from: 'post/a.post.json', to: 'post/b.post.json' };
    await moveRenamedDoc(item, c, failed);
    expect(failed).toHaveBeenCalledWith(expect.stringContaining('gone'));
  });
});
