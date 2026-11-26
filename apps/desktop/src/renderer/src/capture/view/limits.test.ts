import { describe, expect, it } from 'vitest';
import { isSaneSection, isSaneSize, MAX_DIMENSION } from './limits';

describe('limits', () => {
  it('accepts device-like sizes', () => {
    expect(isSaneSize(256, 192)).toBe(true);
    expect(isSaneSize(1920, 1440)).toBe(true);
  });
  it('rejects zero, huge, fractional and non-finite sizes', () => {
    expect(isSaneSize(0, 4)).toBe(false);
    expect(isSaneSize(0, 4294967296)).toBe(false);
    expect(isSaneSize(MAX_DIMENSION + 1, 1)).toBe(false);
    expect(isSaneSize(65535, 65535)).toBe(false);
    expect(isSaneSize(8192, 8192)).toBe(false); // pixel budget
    expect(isSaneSize(1.5, 2)).toBe(false);
    expect(isSaneSize(NaN, 2)).toBe(false);
  });
  it('requires the section bytes to cover the claimed size', () => {
    expect(isSaneSection(2, 2, 16, 4)).toBe(true);
    expect(isSaneSection(2, 2, 15, 4)).toBe(false);
    expect(isSaneSection(1000, 1000, 8, 1)).toBe(false);
  });
});
