/**
 * Per-renderer caps on watched non-default sketch files. Each (name, file) pair costs one OS
 * watcher + listener, and a hostile / buggy renderer could otherwise open them without bound.
 * Pure (no electron import) so it is unit-testable.
 */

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
  if ((self.perSketch.get(name) ?? 0) >= MAX_FILES_PER_SKETCH)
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
