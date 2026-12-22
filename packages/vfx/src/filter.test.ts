import { describe, expect, it } from 'vitest';
import { generateLaneShaders } from './codegen';
import { POINT_CLOUD } from './effects/point-cloud';
import { isValidDepth, passesFilter } from './filter';
import { resolveEffect } from './schema';

describe('PositionFromDepth filter (CPU mirror of vfxPassesFilter)', () => {
  const humanOnly = { minConfidence: 1, includeHuman: true, includeNonHuman: false };

  it('rejects invalid depth', () => {
    for (const d of [0, -1, Number.NaN, Infinity, 1e9]) expect(isValidDepth(d)).toBe(false);
    expect(isValidDepth(0.3)).toBe(true);
    expect(passesFilter(Number.NaN, 2, true, humanOnly)).toBe(false);
  });

  it('applies the confidence minimum (0 low .. 2 high)', () => {
    expect(passesFilter(1, 0, true, humanOnly)).toBe(false);
    expect(passesFilter(1, 1, true, humanOnly)).toBe(true);
    expect(passesFilter(1, 2, true, humanOnly)).toBe(true);
    expect(passesFilter(1, 1, true, { ...humanOnly, minConfidence: 2 })).toBe(false);
    expect(passesFilter(1, 0, true, { ...humanOnly, minConfidence: 0 })).toBe(true);
  });

  it('truth table for includeHuman / includeNonHuman', () => {
    const t = (h: boolean, n: boolean, person: boolean) =>
      passesFilter(1, 2, person, { minConfidence: 0, includeHuman: h, includeNonHuman: n });
    expect([t(true, false, true), t(true, false, false)]).toEqual([true, false]);
    expect([t(false, true, true), t(false, true, false)]).toEqual([false, true]);
    expect([t(true, true, true), t(true, true, false)]).toEqual([true, true]);
    expect([t(false, false, true), t(false, false, false)]).toEqual([false, false]);
  });

  it('the WGSL mirror has the same rules', () => {
    const wgsl = generateLaneShaders(resolveEffect(POINT_CLOUD)).spawn;
    expect(wgsl).toContain('if (!(d > 0.0 && d < 1.0e9)) { return false; }');
    expect(wgsl).toContain('if (conf < minConf) { return false; }');
    expect(wgsl).toContain('return select(nonHuman, human, person);');
  });
});
