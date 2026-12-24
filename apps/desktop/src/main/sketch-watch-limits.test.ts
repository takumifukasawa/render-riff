import { describe, expect, it } from 'vitest';
import { MAX_SDF_MAP_FILES } from '@render-riff/scene';
import {
  MAX_FILES_PER_SKETCH,
  MAX_WATCHED_PAIRS_PER_RENDERER,
  createWatchLimits,
  addFolderWatchLimits,
  addWatchLimits,
  checkWatchLimits,
  isWatchedSketchFile,
  removeFolderWatchLimits,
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
  it('a window can load the maps of a full scene, then other ones: sdf/ counts toward the per-renderer cap only (MS1)', () => {
    const w = createWatchLimits();
    for (let i = 0; i < MAX_SDF_MAP_FILES; i++) addWatchLimits(w, 'sdf', `m${i}.glsl`);
    // the slots are used again for other files (file-slots-room.ts), so more are read over time
    for (let i = MAX_SDF_MAP_FILES; i < MAX_WATCHED_PAIRS_PER_RENDERER; i++)
      expect(addWatchLimits(w, 'sdf', `m${i}.glsl`)).toBe(true);
    expect(() => addWatchLimits(w, 'sdf', 'extra.glsl')).toThrow(/too many watched files/);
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

describe('material files vs the caps (M2b)', () => {
  it('17 .material.json + 17 .glsl of materials/ are watched; the other folders keep their caps', () => {
    const w = createWatchLimits();
    for (let i = 0; i < 17; i++) {
      expect(isWatchedSketchFile(`m${i}.material.json`)).toBe(true);
      addWatchLimits(w, 'materials', `m${i}.material.json`);
      addWatchLimits(w, 'materials', `m${i}.glsl`);
    }
    for (let i = 0; i < MAX_SDF_MAP_FILES; i++) addWatchLimits(w, 'sdf', `m${i}.glsl`);
    expect(w.pairs.size).toBe(34 + MAX_SDF_MAP_FILES);
    const other = createWatchLimits();
    addWatchLimits(other, 'materials', 'm.glsl');
    for (let i = 0; i < MAX_FILES_PER_SKETCH; i++) addWatchLimits(other, 'x', `m${i}.glsl`);
    expect(() => addWatchLimits(other, 'x', 'extra.glsl')).toThrow(/too many files/);
  });

  it('when the pairs run out a material file is refused and the existing watches stay', () => {
    const w = createWatchLimits();
    for (let i = 0; i < MAX_SDF_MAP_FILES; i++) addWatchLimits(w, 'sdf', `m${i}.glsl`);
    for (let i = MAX_SDF_MAP_FILES; i < MAX_WATCHED_PAIRS_PER_RENDERER; i++)
      addWatchLimits(w, 'vfx', `m${i}.glsl`);
    const before = [...w.pairs];
    expect(() => checkWatchLimits(w, 'materials', 'a.material.json')).toThrow(
      /too many watched files \(max 64\)/,
    );
    expect([...w.pairs]).toEqual(before);
    // a reload of a file watched already still works
    expect(addWatchLimits(w, 'sdf', 'm0.glsl')).toBe(false);
  });
});

describe('watched folders (G5P3a)', () => {
  it('materials/ and post/ with 34 files each cost 2 and leave room for the SDF and VFX files', () => {
    const w = createWatchLimits();
    addFolderWatchLimits(w, 'materials');
    addFolderWatchLimits(w, 'post');
    for (const folder of ['materials', 'post'])
      for (let i = 0; i < 34; i++) expect(addWatchLimits(w, folder, `m${i}.glsl`)).toBe(false);
    for (let i = 0; i < MAX_SDF_MAP_FILES; i++) addWatchLimits(w, 'sdf', `m${i}.glsl`);
    const vfx = MAX_WATCHED_PAIRS_PER_RENDERER - 2 - MAX_SDF_MAP_FILES;
    for (let i = 0; i < vfx; i++) addWatchLimits(w, 'vfx', `m${i}.glsl`);
    expect(() => addWatchLimits(w, 'vfx', 'extra.glsl')).toThrow(/too many watched files/);
    checkWatchLimits(w, 'materials', 'late.glsl'); // still free
  });

  it('takes over the pairs of files read before, and gives its own back', () => {
    const w = createWatchLimits();
    for (let i = 0; i < MAX_WATCHED_PAIRS_PER_RENDERER - 1; i++)
      addWatchLimits(w, 'vfx', `m${i}.glsl`);
    addWatchLimits(w, 'materials', 'a.glsl');
    expect(() => addFolderWatchLimits(w, 'post')).toThrow(/too many watched files/);
    expect(addFolderWatchLimits(w, 'materials')).toEqual(['materials/a.glsl']);
    expect(addFolderWatchLimits(w, 'materials')).toEqual([]);
    expect(() => addFolderWatchLimits(w, 'post')).toThrow(/too many watched files/);
    removeFolderWatchLimits(w, 'materials');
    expect(addFolderWatchLimits(w, 'post')).toEqual([]);
  });
});
