import { describe, expect, it } from 'vitest';
import { formatValue, precisionOf, slideTo, snapValue, type SliderRange } from './slider-model';

const r: SliderRange = { min: 0, max: 1, step: 0.1 };
describe('slider model', () => {
  it('snaps and clamps without float noise', () => {
    expect(snapValue(0.30000000000000004, r)).toBe(0.3);
    expect(snapValue(0.34, r)).toBe(0.3);
    expect(snapValue(5, r)).toBe(1);
    expect(snapValue(-5, r)).toBe(0);
    expect(snapValue(NaN, r)).toBe(0);
    expect(snapValue(7, { min: 1, max: 10, step: 2 })).toBe(7);
    expect(snapValue(0.123, { min: 0, max: 1, step: 0 })).toBe(0.123);
  });
  it('slideTo: a field key step smaller than the step moves one step; typed values snap', () => {
    // 1 % of 0..1 is 0.01: below the 0.1 step, so the key moves one step
    expect(slideTo(0.51, 0.5, r)).toBe(0.6);
    expect(slideTo(0.49, 0.5, r)).toBe(0.4);
    expect(slideTo(0.9, 0.5, r)).toBe(0.9);
    // a typed value that happens to snap back is not a key press
    expect(slideTo(0.52, 0.5, r)).toBe(0.5);
    expect(slideTo(9, 0.5, r)).toBe(1);
    // a step finer than the key step: plain snapping
    expect(slideTo(0.51, 0.5, { min: 0, max: 1, step: 0.01 })).toBe(0.51);
  });
  it('formats with the step decimals', () => {
    expect(formatValue(0.3, r)).toBe('0.3');
    expect(formatValue(3, { min: 0, max: 10, step: 1 })).toBe('3');
    expect(precisionOf(r)).toBe(1);
    expect(precisionOf({ min: 0, max: 1, step: 0.001 })).toBe(3);
  });
});
