import { describe, expect, it } from 'vitest';
import { bindCurve, evalCurve } from './curve';
import { evalNamedEasing, linearEasing, namedEasing, resolveEasing } from './easing';
import { bindCustomEasing, bindEasings } from './easing-custom';
import { fullTimeline } from './test-fixtures';
import { EASING_FAMILIES, NAMED_EASINGS, type CustomEasing, type NamedEasing } from './types';
import { validateTimeline } from './validate';

const IN_MID: Record<(typeof EASING_FAMILIES)[number], number> = {
  sine: 1 - Math.cos(Math.PI / 4),
  quad: 0.25,
  cubic: 0.125,
  quart: 0.0625,
  quint: 0.03125,
  expo: 2 ** -5,
  circ: 1 - Math.sqrt(0.75),
};
const SAMPLES = [0, 0.05, 0.1, 0.25, 0.4, 0.5, 0.6, 0.75, 0.9, 1];

describe('named easings (0028 §3, A0-3)', () => {
  it.each(NAMED_EASINGS)('%s: E(0) = 0, E(1) = 1', (name) => {
    expect(evalNamedEasing(name, 0)).toBeCloseTo(0, 12);
    expect(evalNamedEasing(name, 1)).toBeCloseTo(1, 12);
  });
  it('linear is the identity', () => {
    for (const s of SAMPLES) expect(evalNamedEasing('linear', s)).toBe(s);
  });
  it.each(EASING_FAMILIES)('%s: known midpoints', (f) => {
    expect(evalNamedEasing(`${f}In`, 0.5)).toBeCloseTo(IN_MID[f], 12);
    expect(evalNamedEasing(`${f}Out`, 0.5)).toBeCloseTo(1 - IN_MID[f], 12);
    expect(evalNamedEasing(`${f}InOut`, 0.5)).toBeCloseTo(0.5, 12);
    // InOut(0.25) = In(0.5) / 2
    expect(evalNamedEasing(`${f}InOut`, 0.25)).toBeCloseTo(IN_MID[f] / 2, 12);
  });
  it.each(EASING_FAMILIES)(
    '%s: Out(s) = 1 − In(1 − s), InOut point-symmetric about (0.5, 0.5)',
    (f) => {
      const e = (d: string, s: number) => evalNamedEasing(`${f}${d}` as NamedEasing, s);
      for (const s of SAMPLES) {
        expect(e('Out', s)).toBeCloseTo(1 - e('In', 1 - s), 12);
        expect(e('InOut', s) + e('InOut', 1 - s)).toBeCloseTo(1, 12);
        expect(e('In', s)).toBeGreaterThanOrEqual(-1e-12);
        expect(e('In', s)).toBeLessThanOrEqual(1 + 1e-12);
      }
    },
  );
  it('expo In(0) is exactly 0 (not 2^-10)', () => {
    expect(evalNamedEasing('expoIn', 0)).toBe(0);
  });
  it('resolveEasing: absent -> linear, named, custom, unknown custom -> linear', () => {
    const customs = bindEasings({
      c: {
        keys: [
          { x: 0, y: 0, interpolation: 'linear' },
          { x: 1, y: 1, interpolation: 'linear' },
        ],
      },
    });
    expect(resolveEasing(undefined)).toBe(linearEasing);
    expect(resolveEasing('quadIn')).toBe(namedEasing('quadIn'));
    expect(resolveEasing('custom:c', customs)).toBe(customs['c']);
    expect(resolveEasing('custom:missing', customs)).toBe(linearEasing);
    expect(resolveEasing('custom:toString', customs)).toBe(linearEasing);
  });
});

describe('custom easings (0028 §3, A0-3)', () => {
  const snap = fullTimeline().easings!['snap']!;

  it('end keys must be (0, 0) and (1, 1) (validate)', () => {
    const bad = (mut: (e: CustomEasing) => void) => {
      const t = fullTimeline();
      mut(t.easings!['snap']!);
      const r = validateTimeline(t);
      expect(r.ok).toBe(false);
      return r.ok ? [] : r.errors.map((e) => e.message);
    };
    expect(bad((e) => (e.keys[0]!.y = 0.1))).toContain('the first key must be (0, 0)');
    expect(bad((e) => (e.keys.at(-1)!.x = 0.9))).toContain('the last key must be (1, 1)');
    expect(validateTimeline(fullTimeline()).ok).toBe(true);
  });
  it('evaluates by the curve segment rules over x (dy/dx tangents, h = Δx)', () => {
    // keys: (0,0) cubic user 0; (0.5,1.1) ease quadOut, auto (extremum -> 0); (1,1) linear
    const E = bindCustomEasing(snap);
    expect(E(0)).toBe(0);
    expect(E(1)).toBe(1);
    expect(E(0.5)).toBeCloseTo(1.1, 12);
    expect(E(0.25)).toBeCloseTo(0.55, 12); // Hermite s = 0.5, both tangents 0
    expect(E(0.75)).toBeCloseTo(1.1 - 0.1 * 0.75, 12); // quadOut(0.5) = 0.75
  });
  it('cubic tangents are dy/dx (unitsPerSecond = 1)', () => {
    const E = bindCustomEasing({
      keys: [
        { x: 0, y: 0, interpolation: 'cubic', tangentMode: 'user', tangent: 2 },
        { x: 1, y: 1, interpolation: 'linear', tangentMode: 'user', tangent: 0 },
      ],
    });
    // Hermite at s = 0.5, h = 1: 0.125·2 + 0.5 = 0.75
    expect(E(0.5)).toBeCloseTo(0.75, 12);
  });
  it('a curve key with custom:<name> uses the bound custom easing', () => {
    const easings = bindEasings({ snap });
    const c = bindCurve(
      [
        { tick: 0, value: 10, interpolation: 'ease', ease: 'custom:snap' },
        { tick: 1000, value: 20, interpolation: 'linear' },
      ],
      24_000,
      easings,
    );
    expect(evalCurve(c, 500)).toBeCloseTo(10 + 10 * 1.1, 12);
    expect(evalCurve(c, 250)).toBeCloseTo(10 + 10 * 0.55, 12);
  });
});
