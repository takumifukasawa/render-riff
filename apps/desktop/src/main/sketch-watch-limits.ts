/**
 * Per-renderer caps on watched non-default sketch files. Each (name, file) pair costs one OS
 * watcher + listener, and a hostile / buggy renderer could otherwise open them without bound.
 * Pure (no electron import) so it is unit-testable.
 */

/** Max distinct watched (name, file) pairs per renderer. */
export const MAX_WATCHED_PAIRS_PER_RENDERER = 64;
/** Max distinct watched files within one sketch (the editable functions are a handful). */
export const MAX_FILES_PER_SKETCH = 16;

export class WatchLimits {
  private readonly pairs = new Set<string>();
  private readonly perSketch = new Map<string, number>();

  has(name: string, file: string): boolean {
    return this.pairs.has(`${name}/${file}`);
  }

  /** Throws when adding (name, file) would pass a cap. Does not record anything. */
  check(name: string, file: string): void {
    if (this.has(name, file)) return;
    if (this.pairs.size >= MAX_WATCHED_PAIRS_PER_RENDERER)
      throw new Error(`sketch: too many watched files (max ${MAX_WATCHED_PAIRS_PER_RENDERER})`);
    if ((this.perSketch.get(name) ?? 0) >= MAX_FILES_PER_SKETCH)
      throw new Error(`sketch ${name}: too many files (max ${MAX_FILES_PER_SKETCH})`);
  }

  /** Record (name, file); throws as `check`. Returns false if it was already recorded. */
  add(name: string, file: string): boolean {
    if (this.has(name, file)) return false;
    this.check(name, file);
    this.pairs.add(`${name}/${file}`);
    this.perSketch.set(name, (this.perSketch.get(name) ?? 0) + 1);
    return true;
  }
}
