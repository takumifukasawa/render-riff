// Counting frame intervals in vsyncs spanned (Q96, F407).
// "No interval over 2 vsync" is read as: no interval spanning 3 or more vsyncs. Frame timestamps
// jitter about +-2.3 ms around the vsync, so one missed vsync (a 2-vsync interval) reads up to
// ~18.9 ms at 8.3 ms and must not fail `x > 2 * vsync`. An interval spans 3+ vsyncs when it is
// longer than 2.5 x the vsync; (1.5, 2.5] x is 2 vsyncs (logged, not failed).
// Shared by the e2e specs and scripts/measure-budget.mjs.

export const OVER_FACTOR = 2.5;
export const TWO_VSYNC_FACTOR = 1.5;

/** @param {number[]} xs */
export function medianOf(xs) {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

/**
 * @param {number[]} intervals ms
 * @param {number} [vsync] ms; defaults to the median interval
 * @returns {{ vsync: number, over: number[], twoVsync: number[] }}
 */
export function classifyVsyncs(intervals, vsync = medianOf(intervals)) {
  return {
    vsync,
    over: intervals.filter((x) => x > OVER_FACTOR * vsync),
    twoVsync: intervals.filter((x) => x > TWO_VSYNC_FACTOR * vsync && x <= OVER_FACTOR * vsync),
  };
}
