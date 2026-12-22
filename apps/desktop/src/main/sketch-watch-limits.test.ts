import { describe, expect, it } from 'vitest';
import { MAX_SDF_MAP_FILES } from '@render-riff/scene';
import {
  MAX_FILES_PER_SKETCH,
  MAX_WATCHED_PAIRS_PER_RENDERER,
  createWatchLimits,
  addWatchLimits,
  checkWatchLimits,
  isWatchedSketchFile,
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

  it('LUT (.cube) loads are not watched, so they never consume a watch slot', () => {
    expect(isWatchedSketchFile(undefined)).toBe(false); // the default file has its own watcher
    expect(isWatchedSketchFile('acceleration.glsl')).toBe(false);
    expect(isWatchedSketchFile('trails.vfx.json')).toBe(true); // G1c: a change rebuilds the lanes
    expect(isWatchedSketchFile('update.glsl')).toBe(true);
    expect(isWatchedSketchFile('look.cube')).toBe(false);
    // the 17th distinct LUT of one sketch loads fine: nothing was recorded for the first 16
    const w = createWatchLimits();
    for (let i = 0; i < MAX_FILES_PER_SKETCH + 1; i++) {
      const file = `lut${i}.cube`;
      if (isWatchedSketchFile(file)) addWatchLimits(w, 'a', file);
    }
    expect(w.pairs.size).toBe(0);
  });
});

describe('SDF map files vs the watch caps (R411, review 4b A3)', () => {
  it('a scene can never reference more SDF map files than one window may load from sdf/', () => {
    expect(MAX_SDF_MAP_FILES).toBeLessThanOrEqual(MAX_FILES_PER_SKETCH);
    const w = createWatchLimits();
    for (let i = 0; i < MAX_SDF_MAP_FILES; i++) addWatchLimits(w, 'sdf', `m${i}.glsl`);
    expect(w.perSketch.get('sdf')).toBe(MAX_SDF_MAP_FILES);
  });
});

describe('custom VFX module files vs the per-sketch cap (G2a)', () => {
  it('vfx/<name>.glsl files are watched and only count toward the per-renderer cap', () => {
    expect(isWatchedSketchFile('pointcloudUpdate.glsl')).toBe(true);
    const w = createWatchLimits();
    for (let i = 0; i < MAX_FILES_PER_SKETCH + 4; i++) addWatchLimits(w, 'vfx', `m${i}.glsl`);
    expect(w.pairs.size).toBe(MAX_FILES_PER_SKETCH + 4);
    // another sketch folder keeps its cap
    for (let i = 0; i < MAX_FILES_PER_SKETCH; i++) addWatchLimits(w, 'x', `m${i}.glsl`);
    expect(() => addWatchLimits(w, 'x', 'one-more.glsl')).toThrow(/too many files/);
  });
});
