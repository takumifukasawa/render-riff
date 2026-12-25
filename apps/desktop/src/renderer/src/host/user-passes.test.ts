import { describe, expect, it } from 'vitest';
import { createLutHolder } from '@render-riff/render-graph/standard';
import type { SketchApi } from '../../../shared/preload-api';
import type { RenderHost } from './render-host';
import { loadGradeLut } from './user-passes';

const cube = (v: number) => `LUT_3D_SIZE 2\n${`${v} ${v} ${v}\n`.repeat(8)}`;

function setup() {
  const lut = createLutHolder();
  const host = { user: { lut } } as unknown as RenderHost;
  const open = new Map<string, { ok: (text: string) => void; fail: (e: Error) => void }>();
  const api = {
    load: (_folder: string, file: string) =>
      new Promise<string>((ok, fail) => void open.set(file, { ok, fail })),
  } as unknown as SketchApi;
  return { lut, open, load: (path: string) => loadGradeLut(host, api, path) };
}

describe('grade LUT loads (RA2)', () => {
  it('two loads that end out of order: the newest request wins, the older one says nothing', async () => {
    const t = setup();
    const [a, b] = [t.load('luts/a.cube'), t.load('luts/b.cube')];
    t.open.get('b.cube')!.ok(cube(0.75));
    expect(await b).toEqual({ path: 'luts/b.cube', error: '' });
    const newest = t.lut.lut;
    expect(newest).not.toBeNull();
    t.open.get('a.cube')!.ok(cube(0.25));
    expect(await a).toBeNull();
    expect(t.lut.lut).toBe(newest);
  });

  it('a load that ends (or fails) after the LUT was cleared does nothing', async () => {
    const t = setup();
    const [a, b] = [t.load('luts/a.cube'), t.load('luts/b.cube')];
    expect(await t.load('')).toEqual({ path: '', error: '' });
    t.open.get('a.cube')!.ok(cube(0.25));
    t.open.get('b.cube')!.fail(new Error('gone'));
    expect([await a, await b]).toEqual([null, null]);
    expect(t.lut.lut).toBeNull();
  });
});
