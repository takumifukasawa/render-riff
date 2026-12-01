import { describe, expect, it } from 'vitest';
import { admitPressGate, createPressGate, RAW_MIN_INTERVAL_MS } from './scene-view-input';

describe('press gate (RF04: raw pointer updates during a press)', () => {
  it('uses a raw update at once and skips the frame-aligned move that repeats its point', () => {
    const g = createPressGate(10, 10);
    expect(admitPressGate(g, true, 14, 10, 100)).toBe(true);
    expect(admitPressGate(g, false, 14, 10, 103)).toBe(false);
  });

  it('skips raw updates closer than RAW_MIN_INTERVAL_MS; the next frame-aligned move catches up', () => {
    const g = createPressGate(0, 0);
    expect(admitPressGate(g, true, 1, 0, 100)).toBe(true);
    expect(admitPressGate(g, true, 2, 0, 100 + RAW_MIN_INTERVAL_MS - 1)).toBe(false);
    expect(admitPressGate(g, false, 2, 0, 100 + RAW_MIN_INTERVAL_MS - 0.5)).toBe(true);
    expect(admitPressGate(g, true, 3, 0, 100 + RAW_MIN_INTERVAL_MS)).toBe(true);
  });

  it('a frame-aligned move alone (no raw updates: older engines) is used every time it moves', () => {
    const g = createPressGate(0, 0);
    expect(admitPressGate(g, false, 0, 0, 1)).toBe(false);
    expect(admitPressGate(g, false, 1, 0, 2)).toBe(true);
    expect(admitPressGate(g, false, 2, 0, 2.1)).toBe(true);
  });
});
