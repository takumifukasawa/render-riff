import { describe, expect, it } from 'vitest';
import { clipLabel, formatBytes, formatElapsed } from './controls-model';

describe('controls model', () => {
  it('formats elapsed time', () => {
    expect(formatElapsed(0)).toBe('0:00');
    expect(formatElapsed(5_400)).toBe('0:05');
    expect(formatElapsed(65_400, true)).toBe('1:05.4');
    expect(formatElapsed(-5)).toBe('0:00');
  });
  it('formats sizes and clip labels', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(3 * 1024 * 1024)).toBe('3.0 MB');
    const l = clipLabel({
      file: 'a.rrclip',
      bytes: 1024 * 1024,
      frames: 150,
      durationMs: 5000,
      modifiedAt: 0,
      recovered: true,
    });
    expect(l).toMatch(/\d\d:\d\d:\d\d · 0:05 · 150 fr · 1.0 MB · recovered/);
  });
});
