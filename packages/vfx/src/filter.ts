/**
 * CPU mirror of the SpawnFromDepth sample filter (WGSL `vfxPassesFilter`, codegen.ts). Keep both
 * in sync; filter.test.ts covers the truth table.
 */
export interface SampleFilter {
  /** ARKit confidence 0 low, 1 medium, 2 high. */
  minConfidence: number;
  includeHuman: boolean;
  includeNonHuman: boolean;
}

/** Valid depth: finite, > 0 and < 1e9 (no-depth pixels are 0 or NaN on the wire). */
export function isValidDepth(d: number): boolean {
  return d > 0 && d < 1e9;
}

export function passesFilter(
  depth: number,
  confidence: number,
  person: boolean,
  f: SampleFilter,
): boolean {
  if (!isValidDepth(depth)) return false;
  if (confidence < f.minConfidence) return false;
  return person ? f.includeHuman : f.includeNonHuman;
}
