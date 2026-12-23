/**
 * Per-renderer caps on watched non-default sketch files. Each (name, file) pair costs one OS
 * watcher + listener, and a hostile / buggy renderer could otherwise open them without bound.
 * Pure (no electron import) so it is unit-testable.
 */
import { MATERIALS_DIR } from '@render-riff/scene';
import { SKETCH_FILE } from './sketch-files';

const EFFECT_FILE_SUFFIX = '.vfx.json';
/** The project's effect folder (packages/vfx `VFX_EFFECTS_DIR`). */
const VFX_DIR = 'vfx';
/** Folders whose files count toward the per-renderer cap only. */
const UNCAPPED_DIRS: ReadonlySet<string> = new Set([VFX_DIR, MATERIALS_DIR]);

/** Max distinct watched (name, file) pairs per renderer. */
export const MAX_WATCHED_PAIRS_PER_RENDERER = 64;
/** Max distinct watched files within one sketch (the editable functions are a handful). */
export const MAX_FILES_PER_SKETCH = 16;
export type WatchLimits = {
  readonly pairs: Set<string>;
  readonly perSketch: Map<string, number>;
};

export function createWatchLimits(): WatchLimits {
  const self: WatchLimits = {
    pairs: new Set<string>(),
    perSketch: new Map<string, number>(),
  };
  return self;
}

export function hasWatchLimits(self: WatchLimits, name: string, file: string): boolean {
  return self.pairs.has(`${name}/${file}`);
}

/** Throws when adding (name, file) would pass a cap. Does not record anything. */
export function checkWatchLimits(self: WatchLimits, name: string, file: string): void {
  if (hasWatchLimits(self, name, file)) return;
  if (self.pairs.size >= MAX_WATCHED_PAIRS_PER_RENDERER)
    throw new Error(`sketch: too many watched files (max ${MAX_WATCHED_PAIRS_PER_RENDERER})`);
  // G1c: effect files (`vfx/<id>.vfx.json`) count toward the per-renderer cap only: a project may
  // hold more effects than a sketch holds editable functions
  // G2a: so do the custom module files next to them (`vfx/<name>.glsl`)
  // M2b: and the material files with their shaders (`materials/`: up to 17 + 17, the renderer's caps)
  if (
    !file.endsWith(EFFECT_FILE_SUFFIX) &&
    !UNCAPPED_DIRS.has(name) &&
    (self.perSketch.get(name) ?? 0) >= MAX_FILES_PER_SKETCH
  )
    throw new Error(`sketch ${name}: too many files (max ${MAX_FILES_PER_SKETCH})`);
}

/** Record (name, file); throws as `check`. Returns false if it was already recorded. */
export function addWatchLimits(self: WatchLimits, name: string, file: string): boolean {
  if (hasWatchLimits(self, name, file)) return false;
  checkWatchLimits(self, name, file);
  self.pairs.add(`${name}/${file}`);
  self.perSketch.set(name, (self.perSketch.get(name) ?? 0) + 1);
  return true;
}

/**
 * Whether a `sketch:load` of `file` starts a watch. Only editable shader functions are watched
 * (the editor shows external edits); the default file has its own per-window watcher and a `.cube`
 * LUT is data nobody edits live, so loading LUTs must not use up the per-sketch watch slots. G1c:
 * a `vfx/<id>.vfx.json` effect file is watched (a change rebuilds the lanes that run it); it is
 * not counted against the per-sketch cap (`checkWatchLimits`). G2a: so is a custom module file
 * `vfx/<name>.glsl` (a change rebuilds the lanes of every effect that names it).
 */
export function isWatchedSketchFile(file: string | undefined): boolean {
  return file !== undefined && file !== SKETCH_FILE && !file.endsWith('.cube');
}
