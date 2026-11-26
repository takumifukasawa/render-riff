import { describe, expect, it } from 'vitest';
import {
  MAX_FILES_PER_SKETCH,
  MAX_WATCHED_PAIRS_PER_RENDERER,
  WatchLimits,
} from './sketch-watch-limits';

describe('WatchLimits', () => {
  it('is idempotent for a pair already watched', () => {
    const w = new WatchLimits();
    expect(w.add('a', 'x.glsl')).toBe(true);
    expect(w.add('a', 'x.glsl')).toBe(false);
  });

  it('rejects more than MAX_FILES_PER_SKETCH files in one sketch', () => {
    const w = new WatchLimits();
    for (let i = 0; i < MAX_FILES_PER_SKETCH; i++) w.add('a', `f${i}.glsl`);
    expect(() => w.check('a', 'extra.glsl')).toThrow(/too many files/);
    expect(() => w.add('a', 'extra.glsl')).toThrow(/too many files/);
    expect(w.add('b', 'extra.glsl')).toBe(true); // another sketch is unaffected
    expect(w.add('a', 'f0.glsl')).toBe(false); // existing still fine
  });

  it('rejects more than MAX_WATCHED_PAIRS_PER_RENDERER pairs overall', () => {
    const w = new WatchLimits();
    for (let i = 0; i < MAX_WATCHED_PAIRS_PER_RENDERER; i++) w.add(`s${i}`, 'u.glsl');
    expect(() => w.add('one-more', 'u.glsl')).toThrow(/too many watched files/);
  });
});
