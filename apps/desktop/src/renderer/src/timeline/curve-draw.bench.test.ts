import { describe, expect, it } from 'vitest';
import { createTimelineAsset, type TimelineAsset, type TimelineKey } from '@render-riff/timeline';
import { curveBinds, toShownCurves, type CurvesScale } from './curve-view';
import { drawCurves } from './curve-draw';
import { curveTokens } from './curve-draw-fixtures';

/**
 * CE4 bench (decision 0033 §5-5 (a)): path build time and bind counts for 24 shown curves and for
 * one curve of 20 000 keys in view; one bind per changed curve per move. The context is a bare
 * no-op, so the times are the painter's own work (path, memo, loops), not canvas rasterisation.
 */

const noop = () => undefined;
const ctx = new Proxy({ measureText: () => ({ width: 10 }) } as Record<string, unknown>, {
  get: (t, p: string) => (p in t ? t[p] : noop),
  set: () => true,
}) as unknown as CanvasRenderingContext2D;

const TPF = 400;
const W = 1200;
const H = 600;

function keysOf(n: number, seed: number, span: number): TimelineKey[] {
  const out: TimelineKey[] = [];
  for (let i = 0; i < n; i++) {
    out.push({
      tick: Math.round((i * span) / n),
      value: Math.sin(i * 0.37 + seed) * 5 + seed,
      interpolation: i % 3 === 0 ? 'linear' : 'cubic',
    });
  }
  return out;
}

/** 8 property tracks x 3 channels = 24 curves of `n` keys, one clip each. */
function curves24(n: number): TimelineAsset {
  const span = 2000 * TPF;
  const a = createTimelineAsset(span);
  a.tickResolution = 24_000;
  a.displayRate = { num: 60, den: 1 };
  a.tracks = Array.from({ length: 8 }, (_, t) => ({
    id: `t${t}`,
    kind: 'property' as const,
    binding: `E${t}`,
    clips: [
      {
        id: 'c',
        start: 0,
        duration: span,
        curves: [0, 1, 2].map((channel) => ({
          property: 'transform.t' as const,
          channel,
          keys: keysOf(n, t * 3 + channel, span),
        })),
      },
    ],
  }));
  return a;
}

const shownOf = (a: TimelineAsset) =>
  toShownCurves(
    a.tracks.flatMap((t) => [0, 1, 2].map((c) => ({ trackId: t.id, curve: `transform.t:${c}` }))),
  );

const median = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)]!;

function time(f: () => void, runs = 15): { median: number; p95: number } {
  const ts: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    f();
    ts.push(performance.now() - t0);
  }
  ts.sort((a, b) => a - b);
  return { median: median(ts), p95: ts[Math.floor(ts.length * 0.95)]! };
}

describe('Curves painter bench (CE4)', () => {
  it('24 curves: one bind each on the first draw, none on a redraw; draw time', () => {
    const a = curves24(400);
    const curves = shownOf(a);
    expect(curves).toHaveLength(24);
    // fit all: 2000 frames over 1200 px
    const scale: CurvesScale = {
      originTick: 0,
      pxPerTick: W / (2000 * TPF),
      valueTop: 30,
      pxPerValue: 10,
    };
    const draw = () =>
      drawCurves(ctx, W, H, curveTokens, { asset: a, scale, curves, duration: a.duration });
    const b0 = curveBinds();
    const stats = draw();
    expect(curveBinds() - b0).toBe(24);
    expect(stats.curves).toBe(24);
    // vertices are bounded by the width, not by the key count (400 keys / curve)
    expect(stats.vertices).toBeLessThanOrEqual(24 * 4 * W);
    const b1 = curveBinds();
    const t = time(draw);
    expect(curveBinds()).toBe(b1);
    console.log(
      `CE4 bench 24 curves x 400 keys: median ${t.median.toFixed(2)} ms, p95 ${t.p95.toFixed(2)} ms, vertices ${stats.vertices}, keys ${stats.keys}`,
    );
    expect(t.median).toBeLessThan(16);
  });

  it('one curve of 20 000 keys in view: bounded vertices, draw time', () => {
    const a = curves24(1);
    const track = a.tracks[0] as { clips: { curves: { keys: TimelineKey[] }[] }[] };
    track.clips[0]!.curves[0]!.keys = keysOf(20_000, 1, 2000 * TPF);
    const curves = toShownCurves([{ trackId: 't0', curve: 'transform.t:0' }]);
    const scale: CurvesScale = {
      originTick: 0,
      pxPerTick: W / (2000 * TPF),
      valueTop: 8,
      pxPerValue: 40,
    };
    const draw = () =>
      drawCurves(ctx, W, H, curveTokens, { asset: a, scale, curves, duration: a.duration });
    const first = time(draw, 1); // includes the bind of 20 000 keys
    const stats = draw();
    expect(stats.vertices).toBeLessThanOrEqual(4 * W + 8);
    expect(stats.keys).toBeLessThanOrEqual(W / 2 + 8); // decimated to one per 2 px
    const t = time(draw);
    console.log(
      `CE4 bench 1 curve x 20000 keys: first (with bind) ${first.median.toFixed(2)} ms, median ${t.median.toFixed(2)} ms, p95 ${t.p95.toFixed(2)} ms, vertices ${stats.vertices}, keys ${stats.keys}`,
    );
    expect(t.median).toBeLessThan(16);
  });

  it('one bind per changed curve per move (24 shown)', () => {
    const a = curves24(200);
    const curves = shownOf(a);
    const scale: CurvesScale = {
      originTick: 0,
      pxPerTick: W / (2000 * TPF),
      valueTop: 30,
      pxPerValue: 10,
    };
    const draw = () =>
      drawCurves(ctx, W, H, curveTokens, { asset: a, scale, curves, duration: a.duration });
    draw();
    const c = (a.tracks[3] as { clips: { curves: { keys: TimelineKey[] }[] }[] }).clips[0]!
      .curves[1]!;
    const b0 = curveBinds();
    const ts: number[] = [];
    for (let move = 0; move < 30; move++) {
      // a drag move replaces the dragged curve's keys array (and nothing else)
      c.keys = c.keys.map((k, i) => (i === 50 ? { ...k, value: (k.value as number) + move } : k));
      const t0 = performance.now();
      draw();
      ts.push(performance.now() - t0);
    }
    expect(curveBinds() - b0).toBe(30);
    console.log(
      `CE4 bench drag redraw (1 changed of 24 curves x 200 keys): median ${median(ts).toFixed(2)} ms`,
    );
  });
});
