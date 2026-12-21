import { describe, expect, it } from 'vitest';
import { bindCurve, evalCurve } from './curve';
import {
  curvePath,
  effectiveTangentSides,
  curveSlopeAt,
  resolvedTangents,
  tangentModeOps,
  type CurveKeyRef,
} from './curve-edit';
import { applyDocOps } from '@render-riff/doc-ops';
import type { TimelineAsset, TimelineKey } from './types';
import { validateTimeline } from './validate';

const TR = 24_000;
const k = (
  tick: number,
  value: TimelineKey['value'],
  extra: Partial<TimelineKey> = {},
): TimelineKey => ({ tick, value, interpolation: 'cubic', ...extra }) as TimelineKey;

function asset(keys: TimelineKey[], extra: Partial<TimelineAsset> = {}): TimelineAsset {
  return {
    format: 'render-riff.timeline',
    version: 1,
    tickResolution: TR,
    displayRate: { num: 60, den: 1 },
    evaluation: 'subFrame',
    duration: 240_000,
    tracks: [
      {
        id: 't',
        kind: 'property',
        binding: 'Cam',
        clips: [
          {
            id: 'c',
            start: 0,
            duration: 240_000,
            curves: [{ property: 'transform.t', channel: 0, keys }],
          },
        ],
      },
    ],
    ...extra,
  };
}
const ref = (keyIndex: number): CurveKeyRef => ({
  trackId: 't',
  clipId: 'c',
  curveIndex: 0,
  keyIndex,
});
const keysOf = (a: TimelineAsset) =>
  (a.tracks[0] as { clips: { curves: { keys: TimelineKey[] }[] }[] }).clips[0]!.curves[0]!.keys;

/** Apply ops, assert the result validates, return the new key list. */
function apply(a: TimelineAsset, ops: Parameters<typeof applyDocOps>[1]): TimelineAsset {
  const r = applyDocOps(a, ops);
  if (!r.ok) throw new Error(r.error.message);
  const next = r.doc as TimelineAsset;
  const v = validateTimeline(next);
  expect(v.ok, JSON.stringify(v)).toBe(true);
  return next;
}
/** Max |value| difference of two key lists over the key range, sampled densely. */
function maxDiff(a: TimelineKey[], b: TimelineKey[]): number {
  const ca = bindCurve(a, TR);
  const cb = bindCurve(b, TR);
  const end = a[a.length - 1]!.tick;
  let m = 0;
  for (let i = 0; i <= 400; i++) {
    const t = (end * i) / 400;
    m = Math.max(m, Math.abs(evalCurve(ca, t) - evalCurve(cb, t)));
  }
  return m;
}

const wave = (): TimelineKey[] => [
  k(0, 0),
  k(24_000, 1),
  k(48_000, 3),
  k(72_000, 2.5),
  k(96_000, 5),
];

describe('resolvedTangents', () => {
  it('returns bound in / out slopes: auto end keys 0, user / break as stored', () => {
    const keys = [
      k(0, 0),
      k(24_000, 1, { tangentMode: 'user', tangent: 4 }),
      k(48_000, 0, { tangentMode: 'break', inTangent: 1, outTangent: -2 }),
      k(72_000, 3),
    ];
    const r = resolvedTangents(keys, TR);
    expect(r.out[0]).toBe(0);
    expect(r.in[1]).toBe(4);
    expect(r.out[1]).toBe(4);
    expect(r.in[2]).toBe(1);
    expect(r.out[2]).toBe(-2);
    expect(r.in[3]).toBe(0);
  });
});

describe('curveSlopeAt', () => {
  it('linear: slope per second; constant 0; outside the key range 0', () => {
    const c = bindCurve(
      [
        k(0, 0, { interpolation: 'linear' }),
        k(24_000, 2, { interpolation: 'constant' }),
        k(48_000, 5),
      ],
      TR,
    );
    expect(curveSlopeAt(c, 12_000)).toBeCloseTo(2, 9);
    expect(curveSlopeAt(c, 36_000)).toBe(0);
    expect(curveSlopeAt(c, -100)).toBe(0);
    expect(curveSlopeAt(c, 60_000)).toBe(0);
  });
  it('cubic: matches a numeric derivative', () => {
    const c = bindCurve(wave(), TR);
    for (const t of [3000, 30_000, 60_000, 90_000]) {
      const d = 1;
      const num = ((evalCurve(c, t + d) - evalCurve(c, t - d)) / (2 * d)) * TR;
      expect(curveSlopeAt(c, t)).toBeCloseTo(num, 3);
    }
  });
  it('ease: matches a numeric derivative', () => {
    const c = bindCurve([k(0, 0, { interpolation: 'ease', ease: 'quadInOut' }), k(48_000, 4)], TR);
    const t = 12_000;
    const num = ((evalCurve(c, t + 1) - evalCurve(c, t - 1)) / 2) * TR;
    expect(curveSlopeAt(c, t)).toBeCloseTo(num, 2);
  });
});

describe('tangentModeOps: shape-keeping switches', () => {
  const all = (n: number) => Array.from({ length: n }, (_, i) => ref(i));

  it('auto -> user stores the resolved slope (end keys 0) and keeps the curve', () => {
    const a = asset(wave());
    const r = tangentModeOps(a, all(5), 'user');
    expect(r.skipped).toBe(0);
    const next = apply(a, r.ops);
    const ks = keysOf(next);
    expect(ks.every((x) => x.tangentMode === 'user')).toBe(true);
    expect(ks[0]!.tangent).toBe(0);
    expect(ks[4]!.tangent).toBe(0);
    expect(ks[2]!.tangent).toBeCloseTo(resolvedTangents(wave(), TR).out[2]!, 12);
    expect(maxDiff(wave(), ks)).toBeLessThan(1e-12);
  });

  it('user -> break copies to both sides; break -> user takes the cubic side', () => {
    const base = wave().map((x, i) =>
      i === 2 ? { ...x, tangentMode: 'user' as const, tangent: 1.5 } : x,
    );
    const a = asset(base);
    const b = apply(a, tangentModeOps(a, [ref(2)], 'break').ops);
    expect(keysOf(b)[2]).toMatchObject({ tangentMode: 'break', inTangent: 1.5, outTangent: 1.5 });
    expect('tangent' in keysOf(b)[2]!).toBe(false);
    expect(maxDiff(base, keysOf(b))).toBeLessThan(1e-12);

    // out segment not cubic (key 2 linear): only inTangent matters -> user takes it.
    const one = keysOf(b).map((x, i) =>
      i === 2 ? { ...x, interpolation: 'linear' as const, inTangent: 2, outTangent: -9 } : x,
    );
    const a1 = asset(one);
    const u = apply(a1, tangentModeOps(a1, [ref(2)], 'user').ops);
    expect(keysOf(u)[2]).toMatchObject({ tangentMode: 'user', tangent: 2 });
    expect(maxDiff(one, keysOf(u))).toBeLessThan(1e-12);

    // in segment not cubic (key 1 constant): outTangent matters.
    const two = keysOf(b).map((x, i) =>
      i === 1
        ? { ...x, interpolation: 'constant' as const }
        : i === 2
          ? { ...x, inTangent: 2, outTangent: -9 }
          : x,
    );
    const a2 = asset(two);
    const u2 = apply(a2, tangentModeOps(a2, [ref(2)], 'user').ops);
    expect(keysOf(u2)[2]).toMatchObject({ tangent: -9 });
    expect(maxDiff(two, keysOf(u2))).toBeLessThan(1e-12);
  });

  it('break -> user with both sides cubic averages; end keys use the one existing side', () => {
    const base = [
      k(0, 0, { tangentMode: 'break', inTangent: 7, outTangent: 3 }),
      k(24_000, 1, { tangentMode: 'break', inTangent: 2, outTangent: 4 }),
      k(48_000, 0, { tangentMode: 'break', inTangent: 5, outTangent: 8 }),
    ];
    const a = asset(base);
    const next = apply(a, tangentModeOps(a, all(3), 'user').ops);
    const ks = keysOf(next);
    expect(ks[0]!.tangent).toBe(3);
    expect(ks[1]!.tangent).toBe(3);
    expect(ks[2]!.tangent).toBe(5);
  });

  it('any -> auto removes mode and numbers', () => {
    const base = [
      k(0, 0),
      k(24_000, 1, { tangentMode: 'break', inTangent: 2, outTangent: 4 }),
      k(48_000, 0, { tangentMode: 'user', tangent: 1 }),
    ];
    const a = asset(base);
    const ks = keysOf(apply(a, tangentModeOps(a, all(3), 'auto').ops));
    for (const x of ks) {
      expect(x.tangentMode).toBeUndefined();
      expect('tangent' in x || 'inTangent' in x || 'outTangent' in x).toBe(false);
    }
  });

  it('flat: user slope 0; break both sides 0', () => {
    const base = [
      k(0, 0),
      k(24_000, 1, { tangentMode: 'break', inTangent: 2, outTangent: 4 }),
      k(48_000, 3),
    ];
    const a = asset(base);
    const ks = keysOf(apply(a, tangentModeOps(a, all(3), 'flat').ops));
    expect(ks[0]).toMatchObject({ tangentMode: 'user', tangent: 0 });
    expect(ks[1]).toMatchObject({ tangentMode: 'break', inTangent: 0, outTangent: 0 });
    expect(ks[2]).toMatchObject({ tangentMode: 'user', tangent: 0 });
  });

  it('skips and counts non-number keys and unresolvable refs; emits no ops for unchanged keys', () => {
    const base = [
      k(0, 'a', { interpolation: 'constant' }),
      k(24_000, 1),
      k(48_000, 2, { tangentMode: 'user', tangent: 1 }),
    ];
    const a = asset(base);
    const r = tangentModeOps(
      a,
      [ref(0), ref(1), ref(2), ref(9), { ...ref(0), trackId: 'nope' }],
      'user',
    );
    expect(r.skipped).toBe(3);
    expect(r.ops.every((o) => (o.path as (string | number)[]).includes(1))).toBe(true);
    const next = applyDocOps(a, r.ops);
    if (!next.ok) throw new Error(next.error.message);
    expect(keysOf(next.doc as TimelineAsset)[1]!.tangentMode).toBe('user');
  });

  it('works on param track curves and several curves of one clip', () => {
    const a = asset(wave());
    const t = a.tracks[0]!;
    const withParam: TimelineAsset = {
      ...a,
      tracks: [
        t,
        {
          id: 'p',
          kind: 'param',
          param: 'fx.amount',
          clips: [{ id: 'pc', start: 0, duration: 240_000, curves: [{ keys: wave() }] }],
        },
      ],
    };
    const r = tangentModeOps(
      withParam,
      [{ trackId: 'p', clipId: 'pc', curveIndex: 0, keyIndex: 2 }],
      'user',
    );
    const next = apply(withParam, r.ops);
    const pk = (next.tracks[1] as { clips: { curves: { keys: TimelineKey[] }[] }[] }).clips[0]!
      .curves[0]!.keys;
    expect(pk[2]!.tangentMode).toBe('user');
    expect(pk[1]!.tangentMode).toBeUndefined();
  });
});

describe('curvePath', () => {
  const pairs = (p: { ticks: number[]; values: number[] }) =>
    p.ticks.map((t, i) => [t, p.values[i]!] as const);

  it('passes every visible key and agrees with the curve between', () => {
    const keys = wave();
    const c = bindCurve(keys, TR);
    const p = curvePath(c, { fromTick: 0, toTick: 96_000, ticksPerPixel: 100 });
    const pts = pairs(p);
    for (const key of keys)
      expect(pts.some(([t, v]) => t === key.tick && v === key.value)).toBe(true);
    for (const [t, v] of pts) expect(v).toBeCloseTo(evalCurve(c, t), 9);
    // sampled <= 2 px apart
    for (let i = 1; i < p.ticks.length; i++)
      expect(p.ticks[i]! - p.ticks[i - 1]!).toBeLessThanOrEqual(200 + 1e-6);
    expect([...p.ticks]).toEqual([...p.ticks].sort((a, b) => a - b));
  });

  it('constant = step (a vertical jump at the next key); linear = two points', () => {
    const c = bindCurve(
      [k(0, 1, { interpolation: 'constant' }), k(1000, 5, { interpolation: 'linear' }), k(3000, 9)],
      TR,
    );
    const p = pairs(curvePath(c, { fromTick: 0, toTick: 3000, ticksPerPixel: 1 }));
    expect(p).toEqual([
      [0, 1],
      [1000, 1],
      [1000, 5],
      [3000, 9],
    ]);
  });

  it('includes the neighbours of the view so the line leaves the view, and clips the sampling to it', () => {
    const c = bindCurve(wave(), TR);
    const p = curvePath(c, { fromTick: 30_000, toTick: 40_000, ticksPerPixel: 100 });
    expect(p.ticks[0]!).toBeLessThanOrEqual(30_000);
    expect(p.ticks[0]!).toBeGreaterThan(24_000 - 1);
    expect(p.ticks[p.ticks.length - 1]!).toBeGreaterThanOrEqual(40_000);
    expect(p.ticks.length).toBeLessThan(80);
  });

  it('dense keys: one min / max pair per pixel column keeps the extremes and bounds the count', () => {
    const keys: TimelineKey[] = [];
    for (let i = 0; i < 20_000; i++)
      keys.push(k(i * 10, (i % 7) * 1 + (i === 12_345 ? 100 : 0), { interpolation: 'linear' }));
    const c = bindCurve(keys, TR);
    const p = curvePath(c, { fromTick: 0, toTick: 199_990, ticksPerPixel: 200 });
    expect(p.ticks.length).toBeLessThanOrEqual(4 * 1000 + 8);
    expect(Math.max(...p.values)).toBe(100 + (12_345 % 7));
    expect(Math.min(...p.values)).toBe(0);
  });

  it('no keys: empty; one key: one point', () => {
    expect(
      curvePath(bindCurve([], TR), { fromTick: 0, toTick: 100, ticksPerPixel: 1 }).ticks,
    ).toEqual([]);
    const one = curvePath(bindCurve([k(50, 3)], TR), {
      fromTick: 0,
      toTick: 100,
      ticksPerPixel: 1,
    });
    expect(pairs(one)).toEqual([[50, 3]]);
  });
});

describe('effectiveTangentSides (RC5)', () => {
  const lin = (tick: number) => k(tick, 1, { interpolation: 'linear' });
  it('cubic inner key: both sides', () => {
    const keys = [k(0, 0), k(10, 1), k(20, 0)];
    expect(effectiveTangentSides(keys, 1)).toEqual({ in: true, out: true });
  });
  it('end keys lose the missing side', () => {
    const keys = [k(0, 0), k(10, 1)];
    expect(effectiveTangentSides(keys, 0)).toMatchObject({
      in: false,
      out: true,
      reasonIn: 'first-key',
    });
    expect(effectiveTangentSides(keys, 1)).toMatchObject({
      in: true,
      out: false,
      reasonOut: 'last-key',
    });
  });
  it('a non-cubic key has no Out; In follows the previous key', () => {
    const keys = [k(0, 0), lin(10), k(20, 0)];
    expect(effectiveTangentSides(keys, 1)).toMatchObject({
      in: true,
      out: false,
      reasonOut: 'not-cubic',
    });
    expect(effectiveTangentSides(keys, 2)).toMatchObject({
      in: false,
      out: false,
      reasonIn: 'not-cubic',
    });
  });
  it('a non-number key has none', () => {
    const keys = [k(0, 0), k(10, true as unknown as number)];
    expect(effectiveTangentSides(keys, 1)).toMatchObject({
      in: false,
      out: false,
      reasonIn: 'not-number',
    });
  });
});
