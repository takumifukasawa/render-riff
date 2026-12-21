import { describe, expect, it } from 'vitest';
import { SCENE_VERSION, type Entity, type Scene } from '@render-riff/scene';
import { bindTimeline, timelineFieldKey } from './bind';
import { createTimelineOutput, evalBoundTimeline } from './eval';
import {
  createTimelineAsset,
  type Interpolation,
  type PropertyCurve,
  type TimelineKey,
  type PropertyTrack,
  type TimelineAsset,
} from './types';

const TR = { t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] } as Entity['transform'];
const ent = (id: string, name: string, data: Record<string, number> = {}): Entity => ({
  id,
  name,
  parent: null,
  transform: TR,
  components: [{ id: `${id}-c`, type: 'script', data }],
});
const scene = (...entities: Entity[]): Scene => ({ version: SCENE_VERSION, entities });
const lin = (tick: number, value: number) => ({ tick, value, interpolation: 'linear' as const });

function oneTrack(clips: PropertyTrack['clips']): TimelineAsset {
  const a = createTimelineAsset(96_000);
  a.tracks = [{ id: 't', kind: 'property', binding: 'A', clips }];
  return a;
}

describe('evalBoundTimeline (0028 §3-§5)', () => {
  it('reports only changed fields, and a field leaving the layer as changed', () => {
    const a = oneTrack([
      {
        id: 'c1',
        start: 0,
        duration: 24_000,
        postExtrapolation: 'none',
        curves: [
          { property: 'transform.t', channel: 0, keys: [lin(0, 0), lin(12_000, 1)] },
          { component: 'script', property: 'k', keys: [lin(0, 3)] },
        ],
      },
    ]);
    const b = bindTimeline(a, scene(ent('e', 'A', { k: 0 })));
    const o = createTimelineOutput(b);
    const ti = b.fieldIndex.get(timelineFieldKey('e', 'transform.t'))!;
    const ki = b.fieldIndex.get(timelineFieldKey('e', 'components.e-c.data.k'))!;
    expect(evalBoundTimeline(b, 0, o)).toBe(2); // first frame: everything written is new
    expect(evalBoundTimeline(b, 6000, o)).toBe(1);
    expect(Array.from(o.changedFields.subarray(0, o.changedFieldCount))).toEqual([ti]);
    expect(o.fields[ki]!.changed).toBe(false);
    expect(o.fields[ti]!.numbers[0]).toBeCloseTo(0.5);
    expect(o.fields[ti]!.written[1]).toBe(0); // channel 1 is not animated
    // after the last key the value holds: nothing changes
    evalBoundTimeline(b, 12_000, o);
    expect(evalBoundTimeline(b, 18_000, o)).toBe(0);
    // past the clip with post `none`: both fields leave the layer
    expect(evalBoundTimeline(b, 30_000, o)).toBe(2);
    expect(o.fields[ti]!.written[0]).toBe(0);
    expect(evalBoundTimeline(b, 31_000, o)).toBe(0);
  });

  it('evaluates frameLocked timelines at the start of the display frame', () => {
    const a = oneTrack([
      {
        id: 'c1',
        start: 0,
        duration: 24_000,
        curves: [{ property: 'transform.t', channel: 0, keys: [lin(0, 0), lin(24_000, 24_000)] }],
      },
    ]);
    const sub = bindTimeline(a, scene(ent('e', 'A')));
    const so = createTimelineOutput(sub);
    evalBoundTimeline(sub, 650, so);
    expect(so.fields[0]!.numbers[0]).toBeCloseTo(650);
    a.evaluation = 'frameLocked'; // 400 ticks per frame at 24000 / 60
    const fl = bindTimeline(a, scene(ent('e', 'A')));
    const fo = createTimelineOutput(fl);
    evalBoundTimeline(fl, 650, fo);
    expect(fo.tick).toBe(400);
    expect(fo.fields[0]!.numbers[0]).toBeCloseTo(400);
    expect(evalBoundTimeline(fl, 790, fo)).toBe(0); // same frame
  });

  it('carries the clip ease weight; non-numbers are written only while it is > 0', () => {
    const a = oneTrack([
      {
        id: 'c1',
        start: 0,
        duration: 24_000,
        easeIn: { ticks: 12_000 },
        preExtrapolation: 'none',
        curves: [
          { component: 'script', property: 'k', keys: [lin(0, 10)] },
          {
            component: 'script',
            property: 'mode',
            keys: [{ tick: 0, value: 'on', interpolation: 'constant' }],
          },
        ],
      },
    ]);
    const b = bindTimeline(a, scene(ent('e', 'A', { k: 0 })));
    const o = createTimelineOutput(b);
    const ki = b.fieldIndex.get(timelineFieldKey('e', 'components.e-c.data.k'))!;
    const mi = b.fieldIndex.get(timelineFieldKey('e', 'components.e-c.data.mode'))!;
    evalBoundTimeline(b, 0, o);
    expect(o.fields[ki]!.weights[0]).toBe(0);
    expect(o.fields[ki]!.written[0]).toBe(1);
    expect(o.fields[mi]!.written[0]).toBe(0);
    evalBoundTimeline(b, 6000, o);
    expect(o.fields[ki]!.weights[0]).toBeCloseTo(0.5);
    expect(o.fields[mi]!.values[0]).toBe('on');
  });

  it('lets a later track win a channel, and shows the earlier one where the later writes nothing', () => {
    const a = createTimelineAsset(96_000);
    const curve = (v: number): PropertyCurve => ({
      property: 'transform.s',
      channel: 0,
      keys: [lin(0, v)],
    });
    a.tracks = [
      {
        id: 't1',
        kind: 'property',
        binding: 'A',
        clips: [{ id: 'c', start: 0, duration: 48_000, curves: [curve(1)] }],
      },
      {
        id: 't2',
        kind: 'property',
        binding: 'A',
        clips: [
          { id: 'c', start: 0, duration: 24_000, postExtrapolation: 'none', curves: [curve(2)] },
        ],
      },
    ];
    const b = bindTimeline(a, scene(ent('e', 'A')));
    const o = createTimelineOutput(b);
    evalBoundTimeline(b, 0, o);
    expect(o.fields[0]!.numbers[0]).toBe(2);
    evalBoundTimeline(b, 30_000, o);
    expect(o.fields[0]!.numbers[0]).toBe(1);
  });
});

// Node globals for the bench (the package compiles without node types).
declare const process: {
  memoryUsage(): { heapUsed: number };
  stdout: { write(s: string): void };
};
declare const performance: { now(): number };

/** A0-6: 50 tracks / 10 000 keys / 100 fields, segments cycling through `modes`. */
function benchAsset(
  modes: readonly Interpolation[],
  retime: { speed?: number; loop?: { ticks: number } } = {},
): { asset: TimelineAsset; scene: Scene } {
  const a = createTimelineAsset(24_000 * 60);
  const entities: Entity[] = [];
  for (let i = 0; i < 50; i++) {
    entities.push(ent(`e${i}`, `E${i}`, { a: 0, b: 0 }));
    const curves: PropertyCurve[] = ['a', 'b'].map((p, j) => ({
      component: 'script',
      property: p,
      // 100 curves x 100 keys = 10 000 keys
      keys: Array.from({ length: 100 }, (_, k): TimelineKey => {
        const interpolation = modes[(k + j) % modes.length]!;
        return {
          tick: k * 14_000,
          value: Math.sin(i + j + k),
          interpolation,
          ...(interpolation === 'ease' ? { ease: 'quadInOut' as const } : {}),
        };
      }),
    }));
    a.tracks.push({
      id: `t${i}`,
      kind: 'property',
      binding: `E${i}`,
      clips: [{ id: 'c', start: 0, duration: 24_000 * 60, curves, ...retime }],
    });
  }
  return { asset: a, scene: { version: SCENE_VERSION, entities } };
}

/** Time per frame (best of 9 runs of 2000 frames: robust under load) and median heap growth. */
function bench(
  modes: readonly Interpolation[],
  retime: { speed?: number; loop?: { ticks: number } } = {},
): { ms: number; bytes: number } {
  const { asset, scene: s } = benchAsset(modes, retime);
  const b = bindTimeline(asset, s);
  expect(b.tracks).toHaveLength(50);
  expect(b.fields).toHaveLength(100);
  const o = createTimelineOutput(b);
  // the playhead lives in a typed array, as a clock's state would; a little more than one
  // 60 fps frame per step, so segments move on and wrap
  const T = new Float64Array(1);
  const frame = (): void => {
    T[0] = (T[0]! + 400.5) % 1_400_000;
    evalBoundTimeline(b, T[0], o);
  };
  for (let i = 0; i < 20_000; i++) frame(); // warm up (JIT)
  // median over windows of 500 frames: a window holding a GC shrinks, the median ignores it
  const growth: number[] = [];
  for (let w = 0; w < 21; w++) {
    const h0 = process.memoryUsage().heapUsed;
    for (let i = 0; i < 500; i++) frame();
    growth.push((process.memoryUsage().heapUsed - h0) / 500);
  }
  growth.sort((x, y) => x - y);
  let ms = Infinity;
  for (let run = 0; run < 9; run++) {
    const t0 = performance.now();
    for (let i = 0; i < 2000; i++) frame();
    ms = Math.min(ms, (performance.now() - t0) / 2000);
  }
  return { ms, bytes: growth[10]! };
}

describe('param clip default extrapolation (0028 §7, TL22)', () => {
  const paramAsset = (extra: Record<string, unknown> = {}): TimelineAsset => {
    const a = createTimelineAsset(96_000);
    a.tracks = [
      {
        id: 'p',
        kind: 'param',
        param: 'fx.gain',
        clips: [
          {
            id: 'c',
            start: 24_000,
            duration: 24_000,
            curves: [{ keys: [lin(0, 5), lin(24_000, 9)] }],
            ...extra,
          },
        ],
      },
    ];
    return a;
  };
  const written = (a: TimelineAsset, t: number): number => {
    const b = bindTimeline(a, scene(ent('e', 'A')));
    const o = createTimelineOutput(b);
    evalBoundTimeline(b, t, o);
    return o.fields[0]!.written[0]!;
  };

  it('writes nothing before the first clip and after the last by default (shows base)', () => {
    expect(written(paramAsset(), 0)).toBe(0);
    expect(written(paramAsset(), 12_000)).toBe(0);
    expect(written(paramAsset(), 30_000)).toBe(1);
    expect(written(paramAsset(), 60_000)).toBe(0);
  });

  it('an explicit hold is kept', () => {
    const a = paramAsset({ preExtrapolation: 'hold', postExtrapolation: 'hold' });
    expect(written(a, 0)).toBe(1);
    expect(written(a, 60_000)).toBe(1);
  });

  it('property clips still hold by default', () => {
    const a = oneTrack([
      {
        id: 'c',
        start: 24_000,
        duration: 24_000,
        curves: [{ property: 'transform.t', channel: 0, keys: [lin(0, 1)] }],
      },
    ]);
    const b = bindTimeline(a, scene(ent('e', 'A')));
    const o = createTimelineOutput(b);
    evalBoundTimeline(b, 0, o);
    expect(o.fields[0]!.written[0]).toBe(1);
    evalBoundTimeline(b, 90_000, o);
    expect(o.fields[0]!.written[0]).toBe(1);
  });
});

describe('clip speed / loop evaluation (LS1)', () => {
  const valueAt = (clip: Record<string, unknown>, t: number): number => {
    const a = oneTrack([
      {
        id: 'c',
        start: 1000,
        duration: 4000,
        curves: [{ property: 'transform.t', channel: 0, keys: [lin(0, 0), lin(1000, 10)] }],
        ...clip,
      } as PropertyTrack['clips'][number],
    ]);
    const b = bindTimeline(a, scene(ent('e', 'A')));
    const o = createTimelineOutput(b);
    evalBoundTimeline(b, t, o);
    return o.fields[0]!.numbers[0]!;
  };

  it('old clips (no fields) evaluate identically to explicit speed 1, fractional ticks too', () => {
    for (const t of [0, 999.5, 1000, 1234.567, 1500.25, 2000, 2999.999, 6000])
      expect(valueAt({}, t)).toBe(valueAt({ speed: 1 }, t));
    expect(valueAt({}, 1500)).toBe(5);
  });
  it('curves read u = r·speed', () => {
    expect(valueAt({ speed: 2 }, 1250)).toBeCloseTo(5);
    expect(valueAt({ speed: 0.5 }, 2000)).toBeCloseTo(5);
  });
  it('loop wraps curves; post hold at an exact cycle end gives the end value', () => {
    expect(valueAt({ loop: { ticks: 1000 } }, 2500)).toBeCloseTo(5);
    expect(valueAt({ loop: { ticks: 1000 } }, 3000)).toBeCloseTo(0); // next cycle starts
    expect(valueAt({ loop: { ticks: 1000 } }, 9000)).toBeCloseTo(10); // post hold: r = 4000 = 4·L
    // speed 0.1: duration 4000 -> 400 local ticks; L = 100 -> 4 cycles, end value
    expect(valueAt({ speed: 0.1, loop: { ticks: 100 } }, 9000)).toBeCloseTo(1);
  });
  it('frameLocked evaluation with speed / loop samples the frame start', () => {
    const a = oneTrack([
      {
        id: 'c',
        start: 0,
        duration: 24_000,
        speed: 0.1,
        loop: { ticks: 100 },
        curves: [{ property: 'transform.t', channel: 0, keys: [lin(0, 0), lin(100, 10)] }],
      },
    ]);
    a.evaluation = 'frameLocked';
    const b = bindTimeline(a, scene(ent('e', 'A')));
    const o = createTimelineOutput(b);
    const f = b.ticksPerFrame;
    evalBoundTimeline(b, f * 3 + 7, o);
    const v = o.fields[0]!.numbers[0]!;
    expect(v).toBeCloseTo((((f * 3 * 0.1) % 100) / 100) * 10); // frame start, not + 7
    evalBoundTimeline(b, f * 3, o);
    expect(o.fields[0]!.numbers[0]).toBe(v);
  });
  it('clip ease stays on r (timeline time), not on u', () => {
    const clip = {
      speed: 4,
      easeIn: { ticks: 2000 },
      preExtrapolation: 'none',
      curves: [{ property: 'transform.t', channel: 0, keys: [lin(0, 10)] }],
    };
    const a = oneTrack([
      { id: 'c', start: 0, duration: 4000, ...clip } as PropertyTrack['clips'][number],
    ]);
    const b = bindTimeline(a, scene(ent('e', 'A')));
    const o = createTimelineOutput(b);
    evalBoundTimeline(b, 1000, o);
    expect(o.fields[0]!.weights[0]).toBeCloseTo(0.5); // r / easeIn = 1000 / 2000
  });
});

describe('evalBoundTimeline bench (A0-6)', () => {
  it('evaluates 50 tracks / 10 000 keys / 100 fields under 0.2 ms per frame without allocating', () => {
    // evalBoundTimeline creates no object, array or closure per frame. What V8 may still add is
    // boxing a fractional double (16 B HeapNumber, short-lived) where it crosses a call it did
    // not inline: the `T` argument, a track's clip-relative tick `r`, an easing's result. Whether
    // it inlines depends on what ran before (alone this bench measures ~8 B per frame, after the
    // other tests ~400 B), so the bound is one boxed double per track (+ one per curve with
    // `ease` segments): a per-field or per-curve object would exceed it. docs/tech-debt.md.
    const plain = bench(['linear', 'cubic', 'constant']);
    const eased = bench(['linear', 'cubic', 'ease']);
    // LS1: speed / loop clips (u = r·speed wrapped into the cycle) stay in the same budget
    const retimed = bench(['linear', 'cubic', 'constant'], {
      speed: 1.5,
      loop: { ticks: 700_000 },
    });
    process.stdout.write(
      `A0-6 bench: linear/cubic/constant ${(plain.ms * 1000).toFixed(2)} us/frame ${plain.bytes.toFixed(1)} B/frame; ` +
        `with ease ${(eased.ms * 1000).toFixed(2)} us/frame ${eased.bytes.toFixed(1)} B/frame; ` +
        `speed/loop ${(retimed.ms * 1000).toFixed(2)} us/frame ${retimed.bytes.toFixed(1)} B/frame\n`,
    );
    expect(plain.ms).toBeLessThan(0.2);
    expect(eased.ms).toBeLessThan(0.2);
    expect(retimed.ms).toBeLessThan(0.2);
    expect(plain.bytes).toBeLessThanOrEqual(16 * (50 + 1));
    expect(eased.bytes).toBeLessThanOrEqual(16 * (50 + 100 + 1));
    expect(retimed.bytes).toBeLessThanOrEqual(16 * (50 + 1));
  });
});
