import { describe, expect, it } from 'vitest';
import {
  MAX_FILES_PER_SKETCH,
  MAX_WATCHED_PAIRS_PER_RENDERER,
  createWatchLimits,
  addWatchLimits,
  checkWatchLimits,
} from './sketch-watch-limits';

describe('WatchLimits', () => {
  it('is idempotent for a pair already watched', () => {
    const w = createWatchLimits();
    expect(addWatchLimits(w, 'a', 'x.glsl')).toBe(true);
    expect(addWatchLimits(w, 'a', 'x.glsl')).toBe(false);
  });

  it('rejects more than MAX_FILES_PER_SKETCH files in one sketch', () => {
    const w = createWatchLimits();
    for (let i = 0; i < MAX_FILES_PER_SKETCH; i++) addWatchLimits(w, 'a', `f${i}.glsl`);
    expect(() => checkWatchLimits(w, 'a', 'extra.glsl')).toThrow(/too many files/);
    expect(() => addWatchLimits(w, 'a', 'extra.glsl')).toThrow(/too many files/);
    expect(addWatchLimits(w, 'b', 'extra.glsl')).toBe(true); // another sketch is unaffected
    expect(addWatchLimits(w, 'a', 'f0.glsl')).toBe(false); // existing still fine
  });

  it('rejects more than MAX_WATCHED_PAIRS_PER_RENDERER pairs overall', () => {
    const w = createWatchLimits();
    for (let i = 0; i < MAX_WATCHED_PAIRS_PER_RENDERER; i++) addWatchLimits(w, `s${i}`, 'u.glsl');
    expect(() => addWatchLimits(w, 'one-more', 'u.glsl')).toThrow(/too many watched files/);
  });
});
