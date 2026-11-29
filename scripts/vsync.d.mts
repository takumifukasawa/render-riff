// Types for scripts/vsync.mjs (imported by the e2e specs).
export const OVER_FACTOR: number;
export const TWO_VSYNC_FACTOR: number;
export function medianOf(xs: number[]): number;
export function classifyVsyncs(
  intervals: number[],
  vsync?: number,
): { vsync: number; over: number[]; twoVsync: number[] };
