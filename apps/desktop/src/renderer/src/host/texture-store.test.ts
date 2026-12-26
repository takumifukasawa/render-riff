// M4T: the images of `textures/` on the GPU, with a fake decoder and GPU: sharing, reload, the last
// good one, the limits, release and a lost device.
import { describe, expect, it } from 'vitest';
import type { EditorDiagnostic } from '../editor/diagnostics';
import { textureSetOf } from '../stage3/scene/material-textures';
import { textureKit } from './testing/texture-kit';
import {
  createTextureStore,
  frameTextures,
  MAX_TEXTURES,
  statsTextures,
  syncTextures,
  textureStatus,
  type TextureWant,
} from './texture-store';
import { mipSizes, textureBytes } from './texture-upload';

const srgb = (file: string): TextureWant => ({ file, colorSpace: 'srgb' });
const linear = (file: string): TextureWant => ({ file, colorSpace: 'linear' });

function setup(files: Record<string, string>) {
  const kit = textureKit(files);
  const log: string[] = [];
  const diags = new Map<string, readonly EditorDiagnostic[]>();
  const s = createTextureStore({
    ...{ api: kit.api, device: () => kit.gpu.device, now: kit.now, ...kit.images },
    onDiagnostics: (id, list) => {
      diags.set(id, list);
      log.push(...list.map((x) => x.message));
    },
  });
  const settle = async () => {
    for (let i = 0; i < 30; i++) {
      frameTextures(s);
      await new Promise((r) => setTimeout(r, 0));
    }
  };
  return { ...kit, s, log, diags, settle, of: (w: TextureWant) => textureStatus(s, w) };
}

describe('mips', () => {
  it('go down to 1 x 1; the bytes are of all of them', () => {
    expect(mipSizes(5, 2)).toEqual([[5, 2], [2, 1], [1, 1]]); // prettier-ignore
    expect(textureBytes(4, 4)).toBe((16 + 4 + 1) * 4);
  });
});

describe('texture store (M4T)', () => {
  it('asks for nothing until an image is wanted; one texture per file and colour space', async () => {
    const t = setup({ 'a.png': '4x4' });
    await t.settle();
    expect(t.s.asked).toBe(false);
    syncTextures(t.s, [srgb('a.png'), srgb('a.png'), linear('a.png')]);
    expect(t.of(srgb('a.png')).loading).toBe(true);
    await t.settle();
    expect(t.of(srgb('a.png'))).toMatchObject({ loading: false, problem: null });
    expect(t.live.size).toBe(2);
    const { revision } = t.s;
    await t.settle();
    expect(t.s.revision).toBe(revision);
  });

  it('a changed file is read again; a broken or deleted one keeps the last good one and says so', async () => {
    const t = setup({ 'a.png': '4x4' });
    const a = srgb('a.png');
    syncTextures(t.s, [a]);
    await t.settle();
    const first = t.of(a).image!;
    t.put('a.png', '8x8');
    await t.settle();
    const second = t.of(a).image!;
    expect(second.id).not.toBe(first.id);
    expect(t.live.size).toBe(1); // the first one is destroyed, some frames later
    t.put('a.png', 'broken');
    await t.settle();
    expect(t.of(a)).toEqual({
      ...{ image: second, loading: false, over: false },
      problem: 'textures/a.png is not an image that can be read: its last version is used',
    });
    t.put('a.png', null);
    await t.settle();
    expect(t.of(a).problem).toBe('textures/a.png is gone: its last version is used');
    expect(t.of(a).image).toBe(second);
    t.put('a.png', '4x4');
    await t.settle();
    expect(t.of(a).problem).toBeNull();
    expect(t.of(a).image!.id).toBeGreaterThan(second.id);
    // a listing that says nothing new of it reads nothing
    const { length } = t.reads;
    t.put('other.png', '1x1');
    await t.settle();
    expect(t.reads).toHaveLength(length);
  });

  it('M4F1: an image too large by its header is not decoded: a broken one, until the file changes', async () => {
    // a PNG of 30000 x 9
    const header = [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 117, 48, 0, 0, 0, 9]; // prettier-ignore
    const t = setup({ 'a.png': '4x4' });
    const a = srgb('a.png');
    let decoded = 0;
    const { decode } = t.images;
    t.s.d.decode = (data) => (decoded++, decode(data));
    const { read } = t.api;
    let large = true;
    t.s.d.api.read = async (file) =>
      large ? { ...(await read(file)), data: new Uint8Array(header) } : read(file);
    syncTextures(t.s, [a]);
    await t.settle();
    expect(t.of(a)).toMatchObject({
      ...{ image: null, loading: false, over: false },
      problem: 'textures/a.png is 30000 x 9: an image over 16384 pixels a side is not read',
    });
    expect(decoded).toBe(0);
    expect(t.reads).toHaveLength(1);
    large = false;
    t.put('a.png', '8x8');
    await t.settle();
    expect(t.of(a).problem).toBeNull();
    expect(decoded).toBe(1);
  });

  it('a missing file is found when it comes; one that cannot be read is tried again later', async () => {
    const t = setup({ 'big.png': '4x4' });
    t.unreadable.add('big.png');
    syncTextures(t.s, [srgb('none.png'), srgb('big.png')]);
    await t.settle();
    expect(t.of(srgb('none.png')).problem).toBe('textures/none.png does not exist');
    expect(t.of(srgb('big.png')).problem).toBe('textures/big.png cannot be read: too large');
    expect(t.reads).toEqual(['big.png']);
    t.unreadable.clear();
    t.advance(1000);
    t.put('none.png', '2x2');
    await t.settle();
    expect(t.of(srgb('none.png')).image).not.toBeNull();
    expect(t.of(srgb('big.png')).image).not.toBeNull();
  });

  it('33 textures: one diagnostic, the ones that are in stay; it goes when there is room', async () => {
    const names = Array.from({ length: MAX_TEXTURES + 2 }, (_, i) => `t${10 + i}.png`);
    const t = setup(Object.fromEntries(names.map((n) => [n, '2x2'])));
    syncTextures(t.s, names.slice(0, MAX_TEXTURES).map(srgb));
    await t.settle();
    expect(t.log).toEqual([]);
    syncTextures(t.s, [...names].reverse().map(srgb));
    await t.settle();
    expect(t.log).toHaveLength(1);
    expect(t.log[0]).toMatch(/^too many textures: t42\.png, t43\.png not loaded \(limit 32 images/);
    expect(t.live.size).toBe(MAX_TEXTURES);
    expect(t.of(srgb('t42.png'))).toMatchObject({ over: true, loading: false });
    syncTextures(t.s, names.slice(2).map(srgb));
    await t.settle();
    expect(t.of(srgb('t43.png')).image).not.toBeNull();
    expect(t.diags.get('textures')).toEqual([]);
  });

  it('over 512 MB: not used, one diagnostic; loaded once others are given back', async () => {
    const huge = Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((n) => [`${n}.png`, '4096x4096'])); // prettier-ignore
    const t = setup(huge);
    const wants = Object.keys(huge).map(srgb);
    syncTextures(t.s, wants);
    await t.settle();
    expect(t.live.size).toBe(6); // 85.3 MB each with their mips
    expect(t.log).toEqual([expect.stringMatching(/^too many textures: g\.png not loaded/)]);
    syncTextures(t.s, wants.slice(2));
    t.advance(5000);
    await t.settle();
    expect(t.live.size).toBe(5);
    expect(t.of(srgb('g.png')).image).not.toBeNull();
    expect(t.diags.get('textures')).toEqual([]);
  });

  /** Six images of 85.3 MB fit; `a`-`e` are in, the upload of `f` waits, `g` finds no room. */
  const waitingUpload = async () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((n) => `${n}.png`);
    const t = setup(Object.fromEntries(names.map((n) => [n, '4096x4096'])));
    const { upload } = t.images;
    const uploads: string[] = [];
    let end: (how: 'fail' | 'work') => void = () => {};
    t.s.d.upload = async (...args) => {
      uploads.push(args[3]);
      if (args[3].includes('f.png'))
        await new Promise<void>((ok, fail) => {
          end = (how) => (how === 'work' ? ok() : fail(new Error('out of GPU memory')));
        });
      return upload(...args);
    };
    syncTextures(t.s, names.map(srgb));
    await t.settle();
    expect(t.of(srgb('g.png'))).toMatchObject({ image: null, over: true });
    expect(t.log).toEqual([expect.stringMatching(/^too many textures: g\.png not loaded/)]);
    return { ...t, names, uploads, end: (how: 'fail' | 'work') => end(how) };
  };

  it('M4F1: an upload that fails makes room: what was over is loaded, the failed one is left alone', async () => {
    const t = await waitingUpload();
    t.end('fail');
    await t.settle();
    expect(t.of(srgb('g.png'))).toMatchObject({ over: false, problem: null });
    expect(t.of(srgb('g.png')).image).not.toBeNull();
    expect(t.of(srgb('f.png')).problem).toMatch(/does not go to the GPU: out of GPU memory/);
    expect(t.diags.get('textures')).toEqual([]);
    const { length } = t.uploads;
    const reads = t.reads.length;
    await t.settle();
    expect(t.uploads).toHaveLength(length);
    expect(t.reads).toHaveLength(reads);
    expect(t.uploads.filter((u) => u.includes('f.png'))).toHaveLength(1);
  });

  it('M4F1: so does one that nothing wants any more when it ends', async () => {
    const t = await waitingUpload();
    syncTextures(t.s, t.names.filter((n) => n !== 'f.png').map(srgb));
    t.advance(5000);
    await t.settle();
    // its bytes are taken until it ends
    expect(t.of(srgb('g.png')).over).toBe(true);
    t.end('work');
    await t.settle();
    expect(t.of(srgb('g.png')).image).not.toBeNull();
    expect(t.live.size).toBe(6);
    expect(t.diags.get('textures')).toEqual([]);
  });

  it('what nothing uses is given back after a while, not when it is used again before', async () => {
    const t = setup({ 'a.png': '4x4' });
    syncTextures(t.s, [srgb('a.png')]);
    await t.settle();
    syncTextures(t.s, []);
    await t.settle();
    syncTextures(t.s, [srgb('a.png')]);
    t.advance(5000);
    await t.settle();
    expect(t.live.size).toBe(1);
    syncTextures(t.s, []);
    t.advance(5000);
    await t.settle();
    expect(t.live.size).toBe(0);
    expect(statsTextures(t.s)).toMatchObject({ textures: [], bytes: 0, uploads: 1 });
  });

  it('a new device: everything is loaded again on it', async () => {
    const t = setup({ 'a.png': '4x4' });
    const a = srgb('a.png');
    syncTextures(t.s, [a]);
    await t.settle();
    t.gpu.device = null;
    await t.settle();
    expect(t.of(a)).toMatchObject({ image: null, loading: true });
    const next = (t.gpu.device = { id: 2 } as unknown as GPUDevice);
    await t.settle();
    expect(t.of(a).image!.device).toBe(next);
    expect(t.live.size).toBe(1);
  });
});

describe('textureSetOf', () => {
  it('has the bit of each built-in slot with an image; equal images = equal keys', () => {
    const image = (id: number) => ({ id }) as never;
    const none = null;
    expect(textureSetOf([none, none, none, none, none, none, none, none])).toBeNull();
    const a = textureSetOf([image(1), none, image(2), none, image(3), none, none, none])!;
    expect(a.mask).toBe(0b0101);
    expect(a.key).toBe(textureSetOf([image(1), none, image(2), none, image(3), none, none, none])!.key); // prettier-ignore
  });
});
