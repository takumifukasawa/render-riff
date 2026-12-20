import { describe, expect, it } from 'vitest';
import { bindCurve, curveKeyIndex, evalCurve, findSegment } from './curve';
import { evaluationTicks } from './ticks';
import type { TimelineKey } from './types';

const TR = 24_000; // ticks per second: h = hT / TR
const key = (tick: number, value: number, rest: Partial<TimelineKey> = {}): TimelineKey => ({
  tick,
  value,
  interpolation: 'linear',
  ...rest,
});
const hermite = (s: number, v0: number, m0: number, v1: number, m1: number, h: number) =>
  (2 * s ** 3 - 3 * s ** 2 + 1) * v0 +
  (s ** 3 - 2 * s ** 2 + s) * h * m0 +
  (-2 * s ** 3 + 3 * s ** 2) * v1 +
  (s ** 3 - s ** 2) * h * m1;

describe('evalCurve known values (0028 §3, A0-2)', () => {
  it('no keys -> NaN, one key -> its value everywhere', () => {
    expect(evalCurve(bindCurve([], TR), 0)).toBeNaN();
    const c = bindCurve([key(100, 7)], TR);
    for (const t of [-1e6, 0, 100, 1e6]) expect(evalCurve(c, t)).toBe(7);
  });
  it('before the first key -> first value, at / after the last -> last value', () => {
    const c = bindCurve([key(100, 1), key(200, 3)], TR);
    expect(evalCurve(c, 0)).toBe(1);
    expect(evalCurve(c, 200)).toBe(3);
    expect(evalCurve(c, 1e9)).toBe(3);
  });
  it('constant holds the left value', () => {
    const c = bindCurve([key(0, 1, { interpolation: 'constant' }), key(100, 5)], TR);
    expect(evalCurve(c, 50)).toBe(1);
    expect(evalCurve(c, 99.999)).toBe(1);
    expect(evalCurve(c, 100)).toBe(5);
  });
  it('linear', () => {
    const c = bindCurve([key(0, 1), key(100, 5)], TR);
    expect(evalCurve(c, 25)).toBe(2);
    expect(evalCurve(c, 50)).toBe(3);
  });
  it('ease uses E(s) of the left key', () => {
    const c = bindCurve([key(0, 2, { interpolation: 'ease', ease: 'quadIn' }), key(100, 6)], TR);
    expect(evalCurve(c, 50)).toBeCloseTo(2 + 4 * 0.25, 12);
  });
  it('cubic Hermite with break tangents (value per second; h in seconds)', () => {
    const c = bindCurve(
      [
        key(0, 0, { interpolation: 'cubic', tangentMode: 'break', outTangent: 2 }),
        key(TR, 1, { interpolation: 'cubic', tangentMode: 'break', inTangent: 0, outTangent: 9 }),
      ],
      TR,
    );
    expect(evalCurve(c, TR / 2)).toBeCloseTo(0.75, 12);
  });
  it('cubic equals the Bezier with P1 = v0 + m0·h/3, P2 = v1 − m1·h/3', () => {
    const hT = 12_000; // h = 0.5 s
    const [v0, v1, m0, m1] = [3, -1, 4, -6];
    const c = bindCurve(
      [
        key(0, v0, { interpolation: 'cubic', tangentMode: 'user', tangent: m0 }),
        key(hT, v1, { interpolation: 'cubic', tangentMode: 'user', tangent: m1 }),
      ],
      TR,
    );
    const h = hT / TR;
    const p1 = v0 + (m0 * h) / 3;
    const p2 = v1 - (m1 * h) / 3;
    for (const s of [0.1, 0.33, 0.5, 0.9]) {
      const u = 1 - s;
      const bez = u ** 3 * v0 + 3 * u * u * s * p1 + 3 * u * s * s * p2 + s ** 3 * v1;
      expect(evalCurve(c, s * hT)).toBeCloseTo(bez, 10);
    }
  });
  it('tangents do not depend on tickResolution (value per second)', () => {
    const make = (tr: number) =>
      bindCurve(
        [
          key(0, 0, { interpolation: 'cubic', tangentMode: 'user', tangent: 3 }),
          key(tr * 2, 1, { interpolation: 'cubic', tangentMode: 'user', tangent: -1 }),
        ],
        tr,
      );
    const a = make(24_000);
    const b = make(1000);
    for (const sec of [0.2, 0.7, 1.5])
      expect(evalCurve(a, sec * 24_000)).toBeCloseTo(evalCurve(b, sec * 1000), 12);
  });
  it('multi-turn: 0 -> 720 linear midpoint is 360 (no shortest path)', () => {
    const c = bindCurve([key(0, 0), key(1000, 720)], TR);
    expect(evalCurve(c, 500)).toBe(360);
    const back = bindCurve([key(0, 350), key(1000, 10)], TR);
    expect(evalCurve(back, 500)).toBe(180);
  });
});

describe('tangent modes (A0-2)', () => {
  it('break with missing tangents = 0 (smoothstep)', () => {
    const c = bindCurve(
      [
        key(0, 0, { interpolation: 'cubic', tangentMode: 'break' }),
        key(100, 1, { tangentMode: 'break' }),
      ],
      TR,
    );
    expect(c.outTangents[0]).toBe(0);
    expect(c.inTangents[1]).toBe(0);
    expect(evalCurve(c, 25)).toBeCloseTo(3 * 0.0625 - 2 * 0.015625, 12);
  });
  it('user: one tangent in and out; break: separate', () => {
    const c = bindCurve(
      [
        key(0, 0, { interpolation: 'cubic' }),
        key(100, 1, { interpolation: 'cubic', tangentMode: 'user', tangent: 5 }),
        key(200, 2, { interpolation: 'cubic', tangentMode: 'break', inTangent: -2, outTangent: 7 }),
        key(300, 0),
      ],
      TR,
    );
    expect([c.inTangents[1], c.outTangents[1]]).toEqual([5, 5]);
    expect([c.inTangents[2], c.outTangents[2]]).toEqual([-2, 7]);
    const h = 100 / TR;
    expect(evalCurve(c, 150)).toBeCloseTo(hermite(0.5, 1, 5, 2, -2, h), 12);
    expect(evalCurve(c, 230)).toBeCloseTo(hermite(0.3, 2, 7, 0, 0, h), 12);
  });
  it('auto: end keys 0', () => {
    const c = bindCurve(
      [key(0, 0, { interpolation: 'cubic' }), key(100, 1, { interpolation: 'cubic' })],
      TR,
    );
    expect([c.outTangents[0], c.inTangents[1]]).toEqual([0, 0]);
    expect(evalCurve(c, 50)).toBeCloseTo(0.5, 12);
  });
  it('auto: extremum and flat neighbours -> 0', () => {
    const peak = bindCurve(
      [
        key(0, 0, { interpolation: 'cubic' }),
        key(TR, 1, { interpolation: 'cubic' }),
        key(2 * TR, 0),
      ],
      TR,
    );
    expect(peak.inTangents[1]).toBe(0);
    expect(peak.outTangents[1]).toBe(0);
    const flat = bindCurve([key(0, 0), key(TR, 1, { interpolation: 'cubic' }), key(2 * TR, 1)], TR);
    expect(flat.outTangents[1]).toBe(0);
  });
  it('auto: weighted mean of the neighbour slopes (seconds), neighbours count whatever their mode', () => {
    // hL = 1 s, dL = 1; hR = 0.5 s, dR = 2 -> m = (0.5·1 + 1·2) / 1.5 = 5/3 (< 3·min = 3)
    const c = bindCurve(
      [
        key(0, 0, { interpolation: 'constant' }),
        key(TR, 1, { interpolation: 'cubic' }),
        key(TR * 1.5, 2, { interpolation: 'linear' }),
      ],
      TR,
    );
    expect(c.outTangents[1]).toBeCloseTo(5 / 3, 12);
    expect(c.inTangents[1]).toBeCloseTo(5 / 3, 12);
  });
  it('auto: Fritsch–Carlson limit |m| <= 3·min(|dL|, |dR|), sign kept', () => {
    // hL = 1 s, dL = 1; hR = 0.01 s, dR = 100 -> mean 99.02, limited to 3
    const up = bindCurve([key(0, 0), key(TR, 1, { interpolation: 'cubic' }), key(TR + 240, 2)], TR);
    expect(up.outTangents[1]).toBeCloseTo(3, 12);
    const down = bindCurve(
      [key(0, 0), key(TR, -1, { interpolation: 'cubic' }), key(TR + 240, -2)],
      TR,
    );
    expect(down.outTangents[1]).toBeCloseTo(-3, 12);
  });
  it('auto cubic stays within the key values (no overshoot) on a monotone curve', () => {
    const keys = [0, 0.1, 0.15, 3, 3.01, 8].map((v, i) =>
      key(i * 1000 + (i % 2) * 300, v, { interpolation: 'cubic' }),
    );
    const c = bindCurve(keys, TR);
    let prev = -Infinity;
    for (let t = 0; t <= keys.at(-1)!.tick; t += 7) {
      const v = evalCurve(c, t);
      expect(v).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = v;
    }
  });
  it('a cubic segment whose other key is not cubic uses that key tangent (auto value or stored)', () => {
    const c = bindCurve(
      [
        key(0, 0, { interpolation: 'cubic' }),
        key(TR, 1, { interpolation: 'linear' }), // auto, inner: dL = 1, dR = 1 -> 1
        key(2 * TR, 2),
      ],
      TR,
    );
    expect(evalCurve(c, TR / 2)).toBeCloseTo(hermite(0.5, 0, 0, 1, 1, 1), 12);
  });
});

describe('segments (A0-2)', () => {
  it("a key's own tick belongs to the segment on its right", () => {
    const c = bindCurve(
      [
        key(0, 0, { interpolation: 'linear' }),
        key(100, 5, { interpolation: 'constant' }),
        key(200, 9),
      ],
      TR,
    );
    expect(evalCurve(c, 100)).toBe(5);
    expect(evalCurve(c, 150)).toBe(5);
    expect(curveKeyIndex(c, 100)).toBe(1);
    expect(curveKeyIndex(c, 99.999)).toBe(0);
    expect(evalCurve(c, 99.5)).toBeCloseTo(4.975, 12);
  });
  it('sub-frame value between two integer ticks matches the formula', () => {
    const lin = bindCurve([key(100, 0), key(101, 1)], TR);
    expect(evalCurve(lin, 100.25)).toBe(0.25);
    const cub = bindCurve(
      [
        key(0, 1, { interpolation: 'cubic', tangentMode: 'user', tangent: 10 }),
        key(400, 2, { tangentMode: 'user', tangent: -5 }),
      ],
      TR,
    );
    const t = 123.456;
    expect(evalCurve(cub, t)).toBeCloseTo(hermite(t / 400, 1, 10, 2, -5, 400 / TR), 12);
  });
  it('frameLocked is constant within one display frame', () => {
    const tpf = 400; // 24000 / 60
    const c = bindCurve([key(0, 0), key(TR, 60)], TR);
    const at = evalCurve(c, 800);
    for (let T = 800; T < 1200; T += 13.7)
      expect(evalCurve(c, evaluationTicks(T, 'frameLocked', tpf))).toBe(at);
    expect(evalCurve(c, evaluationTicks(1200, 'frameLocked', tpf))).not.toBe(at);
    expect(evalCurve(c, evaluationTicks(900, 'subFrame', tpf))).not.toBe(at);
  });
  it('binary search + segment cache equals a linear scan over 10 000 keys', () => {
    let seed = 12345;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const keys: TimelineKey[] = [];
    let tick = -5000;
    for (let i = 0; i < 10_000; i++) {
      tick += 1 + Math.floor(rnd() * 50);
      keys.push(key(tick, rnd() * 10, { interpolation: 'constant' }));
    }
    const c = bindCurve(keys, TR);
    const scan = (t: number) => {
      if (t < keys[0]!.tick) return 0;
      let i = 0;
      while (i + 1 < keys.length && keys[i + 1]!.tick <= t) i++;
      return i;
    };
    const first = keys[0]!.tick;
    const span = keys.at(-1)!.tick - first;
    const probes: number[] = [];
    for (let t = first - 10; t < first + span + 10; t += 0.73 * 17) probes.push(t); // forward play
    for (let i = 0; i < 2000; i++) probes.push(first + (rnd() * 1.2 - 0.1) * span); // random seeks
    for (const k of keys.slice(0, 500)) probes.push(k.tick, k.tick - 0.5); // exact key ticks
    for (let t = first + span; t > first; t -= 311.3) probes.push(t); // backwards
    for (const t of probes) {
      const i = scan(t);
      expect(curveKeyIndex(c, t)).toBe(i);
      expect(evalCurve(c, t)).toBe(keys[i]!.value);
    }
  });
  it('findSegment uses the cached segment and the next one', () => {
    const c = bindCurve([key(0, 0), key(10, 1), key(20, 2), key(30, 3)], TR);
    expect(findSegment(c, 15)).toBe(1);
    expect(c.segment).toBe(1);
    expect(findSegment(c, 25)).toBe(2);
    expect(findSegment(c, 5)).toBe(0);
  });
  it('non-number values: NaN in values, curveKeyIndex picks the key', () => {
    const keys: TimelineKey[] = [
      { tick: 0, value: 'a', interpolation: 'constant' },
      { tick: 10, value: { binding: 'Cam' }, interpolation: 'constant' },
    ];
    const c = bindCurve(keys, TR);
    expect(c.values[0]).toBeNaN();
    expect(keys[curveKeyIndex(c, 5)]!.value).toBe('a');
    expect(keys[curveKeyIndex(c, 10)]!.value).toEqual({ binding: 'Cam' });
    expect(curveKeyIndex(bindCurve([], TR), 0)).toBe(-1);
  });
});
