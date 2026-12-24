import { describe, expect, it } from 'vitest';
import { octEncode } from '@render-riff/gpu-pass';
import { halfToFloat as graphHalfToFloat } from '@render-riff/render-graph';
import type { CapturePass, CaptureSnapshot, GraphCapture } from '@render-riff/render-graph';
import {
  channelSnapshot,
  countersText,
  decodeChannel,
  depthRange,
  displayLinear,
  floatToHalf,
  formatValue,
  groupByQueue,
  halfToFloat,
  octDecode,
  passChannels,
  passLabel,
  pixelOf,
  renderChannel,
  texelAt,
} from './model';

const snap = (
  pass: string,
  resource: string,
  w: number,
  h: number,
  texel: (x: number, y: number) => number[],
): CaptureSnapshot => {
  const data = new Uint16Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const t = texel(x, y);
      for (let c = 0; c < 4; c++) data[(y * w + x) * 4 + c] = floatToHalf(t[c] ?? 0);
    }
  return {
    pass,
    resource,
    format: 'rgba16float',
    srcWidth: w,
    srcHeight: h,
    width: w,
    height: h,
    data: data.buffer,
  };
};

const pass = (name: string, queue: string, snapshots: number[] = []): CapturePass => ({
  index: 0,
  name,
  queue,
  phases: ['encode'],
  gpuMs: null,
  gpuMsRaw: null,
  cpuMs: 0,
  reads: [],
  writes: [],
  counters: {
    renderPasses: 1,
    computePasses: 0,
    draws: 2,
    drawsIndexed: 1,
    drawsIndirect: 0,
    instances: 12,
    vertices: 0,
    dispatches: 0,
    dispatchesIndirect: 0,
    workgroups: 0,
    bundles: 0,
    copies: 0,
  },
  pipelines: [],
  attachments: [],
  source: null,
  snapshots,
});

describe('half floats', () => {
  it('decodes like the debug tap, keeping > 1, NaN and Inf', () => {
    for (const v of [0, 1, 4, 0.18, 65504, -2.5, 1e-5])
      expect(halfToFloat(floatToHalf(v))).toBeCloseTo(v, 3);
    for (let h = 0; h < 0x10000; h += 97) {
      const a = halfToFloat(h);
      const b = graphHalfToFloat(h);
      expect(Number.isNaN(a) ? Number.isNaN(b) : a === b).toBe(true);
    }
    expect(halfToFloat(floatToHalf(Infinity))).toBe(Infinity);
    expect(Number.isNaN(halfToFloat(floatToHalf(NaN)))).toBe(true);
  });

  it('readout text: values as they are, NaN / Inf flagged', () => {
    expect(formatValue(4)).toEqual({ text: '4.0000', bad: false });
    expect(formatValue(NaN)).toEqual({ text: 'NaN', bad: true });
    expect(formatValue(Infinity)).toEqual({ text: '+Inf', bad: true });
    expect(formatValue(-Infinity).bad).toBe(true);
  });
});

describe('G-buffer decode (decision 0011 layout)', () => {
  it('oct normals round-trip through the gpu-pass encoder (+X, -Z, diagonals)', () => {
    const dirs: [number, number, number][] = [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
      [0, 0, -1],
      [-1, 0, 0],
      [0.6, -0.48, -0.64],
    ];
    for (const n of dirs) {
      const [ex, ey] = octEncode(n);
      const d = octDecode(ex, ey);
      for (let i = 0; i < 3; i++) expect(d[i]).toBeCloseTo(n[i]!, 5);
      // through half floats as the snapshot stores them
      const h = octDecode(halfToFloat(floatToHalf(ex)), halfToFloat(floatToHalf(ey)));
      for (let i = 0; i < 3; i++) expect(Math.abs(h[i]! - n[i]!)).toBeLessThan(2e-3);
    }
  });

  it('channels read their part of the snapshot texel', () => {
    const [ex, ey] = octEncode([1, 0, 0]);
    const t: [number, number, number, number] = [ex, ey, 0.5, 0.25];
    expect(decodeChannel('normal', t).map((v) => +v.toFixed(4))).toEqual([1, 0, 0]);
    expect(decodeChannel('roughness', t)).toEqual([0.5]);
    expect(decodeChannel('metallic', t)).toEqual([0.25]);
    expect(decodeChannel('velocity', [0.01, -0.02, 0, 1])).toEqual([0.01, -0.02]);
    expect(decodeChannel('depth', [0.75, 0, 0, 1])).toEqual([0.75]);
  });

  it('depth range ignores the far plane; depth renders near = white', () => {
    const s = snap('p', 'depth', 3, 1, (x) => [[0.2, 0.6, 1][x]!, 0, 0, 1]);
    expect(depthRange(s).min).toBeCloseTo(0.2, 3);
    expect(depthRange(s).max).toBeCloseTo(0.6, 3);
    const px = renderChannel(s, 'depth', { exposure: 0, tonemap: 'clamp' });
    expect(px[0]).toBe(255);
    expect(px[4]).toBe(0);
    expect(px[8]).toBe(0);
  });

  it('a pass offers the G-buffer channels it has snapshots of', () => {
    const c = {
      snapshots: [
        snap('m', 'scene', 1, 1, () => [1, 1, 1, 1]),
        snap('m', 'gbuffer.albedo', 1, 1, () => [0.5, 0.5, 0.5, 1 / 255]),
        snap('m', 'gbuffer.normal', 1, 1, () => [0, 0, 0.5, 0]),
        snap('m', 'gbuffer.velocity', 1, 1, () => [0, 0, 0, 1]),
        snap('m', 'depth', 1, 1, () => [0.5, 0, 0, 1]),
      ],
    } as unknown as GraphCapture;
    const p = pass('m', 'opaque', [0, 1, 2, 3, 4]);
    expect(passChannels(c, p)).toEqual([
      'color',
      'baseColor',
      'normal',
      'roughness',
      'metallic',
      'velocity',
      'depth',
    ]);
    expect(channelSnapshot(c, p, 'roughness')!.resource).toBe('gbuffer.normal');
    expect(passChannels(c, pass('t', 'post', [0]))).toEqual(['color']);
    expect(passChannels(c, pass('x', 'post', []))).toEqual([]);
  });
});

describe('HDR preview + readout', () => {
  it('reads the raw float of a texel (4.0 stays 4.0)', () => {
    const s = snap('p', 'scene', 4, 2, (x, y) =>
      x === 2 && y === 1 ? [4, 4, 4, 1] : [0.1, 0, 0, 1],
    );
    expect(texelAt(s, 2, 1)).toEqual([4, 4, 4, 1]);
    expect(texelAt(s, 2.7, 1.2)).toEqual([4, 4, 4, 1]);
    expect(texelAt(s, 4, 0)).toBeNull();
  });

  it('exposure and tonemap only change the display, NaN / Inf show magenta', () => {
    expect(displayLinear(4, { exposure: 0, tonemap: 'clamp' })).toBeCloseTo(1, 9);
    expect(displayLinear(4, { exposure: 0, tonemap: 'reinhard' })).toBeLessThan(1);
    expect(displayLinear(0.25, { exposure: 2, tonemap: 'clamp' })).toBeCloseTo(1, 9);
    const s = snap('p', 'scene', 2, 1, (x) => (x === 0 ? [NaN, 0, 0, 1] : [Infinity, 0, 0, 1]));
    const px = renderChannel(s, 'color', { exposure: 0, tonemap: 'clamp' });
    expect([...px.slice(0, 4)]).toEqual([255, 0, 255, 255]);
    expect([...px.slice(4, 8)]).toEqual([255, 0, 255, 255]);
  });

  it('maps a pointer position on the scaled image to a snapshot pixel', () => {
    const s = { width: 854, height: 480 };
    const rect = { left: 10, top: 20, width: 427, height: 240 };
    expect(pixelOf(s, rect, 10, 20)).toEqual({ x: 0, y: 0 });
    expect(pixelOf(s, rect, 10 + 213.5, 20 + 120)).toEqual({ x: 427, y: 240 });
    expect(pixelOf(s, rect, 9, 20)).toBeNull();
  });
});

describe('pass list', () => {
  it('groups consecutive passes by queue in capture order', () => {
    const c = {
      passes: [
        pass('a', 'opaque'),
        pass('b', 'opaque'),
        pass('l', 'lighting'),
        pass('bl', 'post'),
        pass('t', 'post'),
      ],
    } as unknown as GraphCapture;
    expect(
      groupByQueue(c).map((g) => `${g.queue}:${g.passes.map((p) => p.name).join(',')}`),
    ).toEqual(['opaque:a,b', 'lighting:l', 'post:bl,t']);
    expect(countersText(pass('a', 'opaque'))).toBe('3 draws, 12 inst');
  });
});

describe('passLabel (G5P7)', () => {
  it('names a pass of post/ as the Code tab does and leaves the others', () => {
    expect(passLabel('post:scan')).toBe('Post · scan');
    expect(passLabel('post-fallback')).toBe('post-fallback');
  });
});
