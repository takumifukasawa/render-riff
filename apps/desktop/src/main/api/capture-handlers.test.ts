import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppRole } from '../../shared/app-windows';
import { API_METHODS } from '../../shared/api/methods';
import { CAPTURE_INTERNAL, type CaptureResult } from '../../shared/api/methods-capture';
import { createApiError } from '../../shared/api/protocol';
import { registerCaptureHandlers } from './capture-handlers';
import {
  captureDir,
  createCaptureStore,
  encodePng,
  pngSize,
  writeCaptureStore,
} from './capture-png';
import { createApiRouter, routeApiCall } from 'app-mcp-bridge/host';

/** Decode a filter-0 RGBA8 PNG (what encodePng writes) back to its pixels. */
function decode(png: Uint8Array): { width: number; height: number; rgba: Uint8Array } {
  const b = Buffer.from(png);
  expect(b.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  let off = 8;
  let width = 0;
  let height = 0;
  const idat: Buffer[] = [];
  while (off < b.length) {
    const len = b.readUInt32BE(off);
    const type = b.toString('ascii', off + 4, off + 8);
    const data = b.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      expect([data[8], data[9]]).toEqual([8, 6]);
    }
    if (type === 'IDAT') idat.push(data);
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    expect(raw[y * (width * 4 + 1)]).toBe(0);
    rgba.set(raw.subarray(y * (width * 4 + 1) + 1, (y + 1) * (width * 4 + 1)), y * width * 4);
  }
  return { width, height, rgba };
}

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'rr-capture-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('encodePng (AI04)', () => {
  it('round-trips RGBA pixels and states the size in IHDR', () => {
    const rgba = new Uint8Array(3 * 2 * 4).map((_, i) => (i * 37) & 0xff);
    const png = encodePng(rgba, 3, 2);
    expect(pngSize(png)).toEqual({ width: 3, height: 2 });
    const back = decode(png);
    expect(back).toEqual({ width: 3, height: 2, rgba });
  });

  it('refuses a size that does not match the data', () => {
    expect(() => encodePng(new Uint8Array(15), 2, 2)).toThrow();
    expect(() => encodePng(new Uint8Array(0), 0, 0)).toThrow();
  });

  it('pngSize says null for something else', () => {
    expect(pngSize(new Uint8Array(40))).toBeNull();
  });
});

describe('capture store (AI04)', () => {
  it('lives under <temp>/render-riff/captures', () => {
    expect(captureDir('/t')).toBe(join('/t', 'render-riff', 'captures'));
  });

  it('writes files that sort by age and removes the oldest beyond the cap', () => {
    const dir = join(tmp(), 'captures');
    let t = 1_000;
    const s = createCaptureStore({ dir, keep: 3, now: () => t++ });
    const paths = [1, 2, 3, 4, 5].map((n) => writeCaptureStore(s, new Uint8Array([n]), 'game'));
    writeFileSync(join(dir, 'other.txt'), 'x'); // not ours: left alone
    writeCaptureStore(s, new Uint8Array([6]), 'scene');
    const left = readdirSync(dir).sort();
    expect(left).toHaveLength(4);
    expect(left).toContain('other.txt');
    expect(left.filter((f) => f.endsWith('-scene.png'))).toHaveLength(1);
    expect(readdirSync(dir)).not.toContain(paths[0]!.slice(dir.length + 1));
    expect([...readFileSync(paths[4]!)]).toEqual([5]);
  });
});

describe('capture store: per instance, private, exclusive (R702 C8 / A2)', () => {
  const posix = process.platform !== 'win32';

  it('instances sharing the folder do not share the cap, and a dead instance is cleaned up', () => {
    const dir = join(tmp(), 'captures');
    const live = new Set([100, 200]);
    const a = createCaptureStore({ dir, keep: 2, pid: 100, alive: (p) => live.has(p) });
    const b = createCaptureStore({ dir, keep: 2, pid: 200, alive: (p) => live.has(p) });
    const dead = createCaptureStore({ dir, keep: 2, pid: 300, alive: () => false });
    writeCaptureStore(dead, new Uint8Array([9]), 'game');
    const pa = [1, 2].map((n) => writeCaptureStore(a, new Uint8Array([n]), 'game'));
    const pb = [3, 4].map((n) => writeCaptureStore(b, new Uint8Array([n]), 'game'));
    writeCaptureStore(a, new Uint8Array([5]), 'game');
    const left = readdirSync(dir);
    expect(left.filter((f) => f.startsWith('capture-100-'))).toHaveLength(2);
    expect(left.filter((f) => f.startsWith('capture-200-'))).toHaveLength(2);
    expect(left.filter((f) => f.startsWith('capture-300-'))).toHaveLength(0);
    expect(readdirSync(dir)).not.toContain(pa[0]!.slice(dir.length + 1));
    expect([...readFileSync(pb[0]!)]).toEqual([3]);
  });

  it.runIf(posix)('creates the folder 0700 and files 0600', () => {
    const dir = join(tmp(), 'captures');
    const p = writeCaptureStore(createCaptureStore({ dir }), new Uint8Array([1]), 'game');
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(p).mode & 0o777).toBe(0o600);
  });

  it.runIf(posix)('tightens a folder that already exists with wider modes', () => {
    const dir = join(tmp(), 'captures');
    mkdirSync(dir, { mode: 0o755 });
    chmodSync(dir, 0o755);
    writeCaptureStore(createCaptureStore({ dir }), new Uint8Array([1]), 'game');
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });

  it.runIf(posix)('refuses a symlinked folder', () => {
    const real = join(tmp(), 'real');
    mkdirSync(real);
    const dir = join(tmp(), 'link');
    symlinkSync(real, dir);
    expect(() =>
      writeCaptureStore(createCaptureStore({ dir }), new Uint8Array([1]), 'game'),
    ).toThrow(/not a plain directory/);
  });

  it.runIf(posix)('never follows a pre-planted symlink at the file name', () => {
    const dir = join(tmp(), 'captures');
    mkdirSync(dir, { mode: 0o700 });
    const victim = join(tmp(), 'victim.txt');
    writeFileSync(victim, 'keep');
    const s = createCaptureStore({ dir, now: () => 5, pid: 7 });
    // the first name the store will try
    symlinkSync(victim, join(dir, 'capture-7-0000000000005-0001-game.png'));
    const p = writeCaptureStore(s, new Uint8Array([1]), 'game');
    expect(readFileSync(victim, 'utf8')).toBe('keep');
    expect(p).toContain('-0002-game.png');
    expect([...readFileSync(p)]).toEqual([1]);
  });
});

type Call = { role: AppRole; method: string; params: unknown; timeoutMs?: number };

function setup(o: { answer?: (c: Call) => unknown; page?: Uint8Array | null; keep?: number }) {
  const calls: Call[] = [];
  const pages: { width?: number; height?: number }[] = [];
  const router = createApiRouter({
    methods: API_METHODS,
    callWindow: async (role, method, params, timeoutMs) => {
      calls.push({ role, method, params, timeoutMs });
      return o.answer?.({ role, method, params });
    },
  });
  const dir = join(tmp(), 'captures');
  registerCaptureHandlers(router, {
    capturePage: async (size) => {
      pages.push(size);
      return o.page === undefined ? encodePng(new Uint8Array(16), 2, 2) : o.page;
    },
    store: createCaptureStore({ dir, keep: o.keep ?? 50 }),
    waitMs: 100,
  });
  return { router, calls, pages, dir };
}

const frame = (w: number, h: number, seq: number | null) => ({
  width: w,
  height: h,
  seq,
  rgba: new Uint8Array(w * h * 4).fill(200),
});

describe('capture (AI04)', () => {
  it('editorWindow capture that never settles fails with timeout (R702 C8)', async () => {
    const router = createApiRouter({ methods: API_METHODS, callWindow: async () => undefined });
    registerCaptureHandlers(router, {
      capturePage: () => new Promise(() => {}),
      store: createCaptureStore({ dir: join(tmp(), 'captures') }),
      capturePageTimeoutMs: 30,
    });
    await expect(routeApiCall(router, 'capture', { target: 'editorWindow' })).rejects.toMatchObject(
      {
        apiError: { code: 'timeout' },
      },
    );
  });

  it('is in the catalogue as a main method', () => {
    expect(API_METHODS.find((m) => m.name === 'capture')?.target).toBe('main');
    expect(API_METHODS.some((m) => m.name === CAPTURE_INTERNAL.frame)).toBe(false);
  });

  it('game: asks the output for the frame (afterSeq passed on) and writes a PNG', async () => {
    const { router, calls, dir } = setup({ answer: () => frame(4, 2, 7) });
    const res = (await routeApiCall(router, 'capture', {
      target: 'game',
      width: 4,
      afterSeq: 7,
    })) as CaptureResult;
    expect(calls).toEqual([
      {
        role: 'output',
        method: CAPTURE_INTERNAL.frame,
        params: { target: 'game', width: 4, afterSeq: 7, pixels: true, waitMs: 100 },
        timeoutMs: 5_100,
      },
    ]);
    expect(res).toMatchObject({ width: 4, height: 2, seq: 7 });
    expect(res.png).toBeUndefined();
    expect(res.path.startsWith(dir)).toBe(true);
    const back = decode(readFileSync(res.path));
    expect(back.width).toBe(4);
    expect(back.rgba[0]).toBe(200);
  });

  it('inline adds the PNG as base64', async () => {
    const { router } = setup({ answer: () => frame(1, 1, null) });
    const res = (await routeApiCall(router, 'capture', {
      target: 'scene',
      inline: true,
    })) as CaptureResult;
    expect(res.seq).toBeNull();
    expect(Buffer.from(res.png!, 'base64')).toEqual(readFileSync(res.path));
  });

  it('passes the output refusals on (scene view closed, timeout)', async () => {
    const { router } = setup({
      answer: () => {
        throw createApiError('disabled', 'scene view is not open', { reason: 'sceneViewClosed' });
      },
    });
    await expect(routeApiCall(router, 'capture', { target: 'scene' })).rejects.toMatchObject({
      apiError: { code: 'disabled', data: { reason: 'sceneViewClosed' } },
    });
  });

  it('editorWindow: capturePage (scaled), waits for the output frame first with afterSeq', async () => {
    const { router, calls, pages } = setup({ answer: () => ({ ...frame(1, 1, 3), rgba: null }) });
    const plain = (await routeApiCall(router, 'capture', {
      target: 'editorWindow',
    })) as CaptureResult;
    expect(calls).toEqual([]);
    expect(plain).toMatchObject({ width: 2, height: 2, seq: null });
    const after = (await routeApiCall(router, 'capture', {
      target: 'editorWindow',
      afterSeq: 3,
      width: 800,
    })) as CaptureResult;
    expect(calls.map((c) => (c.params as { pixels: boolean }).pixels)).toEqual([false]);
    expect(pages).toEqual([{}, { width: 800 }]);
    expect(after.seq).toBe(3);
  });

  it('editorWindow without an editor is noEditor; an empty image is internal', async () => {
    await expect(
      routeApiCall(setup({ page: null }).router, 'capture', { target: 'editorWindow' }),
    ).rejects.toMatchObject({ apiError: { code: 'noEditor' } });
    await expect(
      routeApiCall(setup({ page: new Uint8Array(0) }).router, 'capture', {
        target: 'editorWindow',
      }),
    ).rejects.toMatchObject({ apiError: { code: 'internal' } });
  });

  it('refuses bad params with invalid + path', async () => {
    const { router, calls } = setup({});
    const bad: [unknown, string][] = [
      [{ target: 'desktop' }, 'target'],
      [{ target: 'game', width: 0 }, 'width'],
      [{ target: 'game', height: 1.5 }, 'height'],
      [{ target: 'game', afterSeq: -1 }, 'afterSeq'],
      [{ target: 'game', inline: 'yes' }, 'inline'],
      [{ target: 'game', zoom: 2 }, 'zoom'],
    ];
    for (const [p, path] of bad)
      await expect(routeApiCall(router, 'capture', p)).rejects.toMatchObject({
        apiError: { code: 'invalid', data: { path: [path] } },
      });
    expect(calls).toEqual([]);
  });

  it('a malformed output answer is internal', async () => {
    const { router } = setup({ answer: () => ({ width: 1 }) });
    await expect(routeApiCall(router, 'capture', { target: 'game' })).rejects.toMatchObject({
      apiError: { code: 'internal' },
    });
  });
});
