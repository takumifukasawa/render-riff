import { describe, expect, it } from 'vitest';
import {
  formatValue,
  parseTypedValue,
  ratioFromPointer,
  ratioOf,
  sliderKeyValue,
  snapValue,
  valueAtRatio,
  type SliderRange,
} from './slider-model';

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
  it('ratio <-> value', () => {
    expect(ratioOf(0.25, r)).toBe(0.25);
    expect(ratioOf(3, r)).toBe(1);
    expect(ratioOf(1, { min: 2, max: 2, step: 1 })).toBe(0);
    expect(valueAtRatio(0.52, r)).toBe(0.5);
    expect(ratioFromPointer(150, 100, 200)).toBe(0.25);
    expect(ratioFromPointer(0, 100, 200)).toBe(0);
    expect(ratioFromPointer(10, 100, 0)).toBe(0);
  });
  it('keys: arrows step, Shift / Page ten steps, Home / End', () => {
    expect(sliderKeyValue('ArrowRight', false, 0.5, r)).toBe(0.6);
    expect(sliderKeyValue('ArrowDown', false, 0.5, r)).toBe(0.4);
    expect(sliderKeyValue('ArrowUp', true, 0, r)).toBe(1);
    expect(sliderKeyValue('PageDown', false, 50, { min: 0, max: 100, step: 1 })).toBe(40);
    expect(sliderKeyValue('Home', false, 0.5, r)).toBe(0);
    expect(sliderKeyValue('End', false, 0.5, r)).toBe(1);
    expect(sliderKeyValue('a', false, 0.5, r)).toBeNull();
  });
  it('typed values: numbers snap / clamp, junk is refused', () => {
    expect(parseTypedValue(' 0.55 ', r)).toBe(0.6);
    expect(parseTypedValue('9', r)).toBe(1);
    expect(parseTypedValue('.5', r)).toBe(0.5);
    expect(parseTypedValue('1e-1', r)).toBe(0.1);
    expect(parseTypedValue('', r)).toBeNull();
    expect(parseTypedValue('abc', r)).toBeNull();
    expect(parseTypedValue('1,5', r)).toBeNull();
    expect(parseTypedValue('Infinity', r)).toBeNull();
  });
  it('formats with the step decimals', () => {
    expect(formatValue(0.3, r)).toBe('0.3');
    expect(formatValue(3, { min: 0, max: 10, step: 1 })).toBe('3');
  });
});
