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

// Decision 0026 (CS05): an interval spanning 3+ vsyncs fails a frame-budget e2e only when it
// overlaps the measured action's own time; the others happen with no action at all (display /
// compositor of a desktop Mac) and are only recorded, with their distance from the nearest action,
// for the idle-drop investigation (CS06). Intervals and actions must be on ONE clock (wall-clock ms:
// performance.timeOrigin + performance.now() of one page, or another page's times shifted by
// `clockOffset`).

/**
 * @param {number[]} ticks ascending timestamps (ms)
 * @returns {Array<{ start: number, end: number, ms: number }>}
 */
export function intervalsOfTicks(ticks) {
  const out = [];
  for (let i = 1; i < ticks.length; i++)
    out.push({ start: ticks[i - 1], end: ticks[i], ms: ticks[i] - ticks[i - 1] });
  return out;
}

/**
 * The tick `n` frames after the first tick at or after `at` (n = 0: that tick). Infinity when the
 * ticks run out or `at` is unknown, so an action whose end cannot be found runs to the end of the
 * window (stricter, never looser).
 * @param {number[]} ticks ascending
 * @param {number | null | undefined} at
 * @param {number} n
 */
export function tickAfter(ticks, at, n) {
  if (at == null || !Number.isFinite(at)) return Infinity;
  const i = ticks.findIndex((t) => t >= at);
  if (i < 0) return Infinity;
  return ticks[i + n] ?? Infinity;
}

/**
 * Offset of another clock from this one (other = this + offset), from round trips sampled as
 * { before, other, after } (this clock before / after reading the other). Takes the sample with the
 * shortest round trip; `err` (half of it) bounds the offset's error: widen the shifted times by it.
 * @param {Array<{ before: number, other: number, after: number }>} samples
 * @returns {{ offset: number, err: number }}
 */
export function clockOffset(samples) {
  if (samples.length === 0) throw new Error('clockOffset: no samples (clocks not aligned)');
  const best = samples.reduce((b, s) => (s.after - s.before < b.after - b.before ? s : b));
  return {
    offset: best.other - (best.before + best.after) / 2,
    err: (best.after - best.before) / 2,
  };
}

/**
 * @typedef {{ start: number, end: number, ms: number, action: number | null, fromAction: number | null }} AttributedInterval
 *   action: index of the overlapping action, else of the nearest one (null with no actions);
 *   fromAction: 0 when it overlaps (or only touches an edge); < 0 = ends that many ms before the action starts; > 0 = starts
 *   that many ms after it ends.
 */

/**
 * Splits the intervals spanning 3+ vsyncs (> OVER_FACTOR x vsync, as `classifyVsyncs`) into those
 * overlapping an action (failing) and the rest (outside: recorded only). Overlap is strict: an
 * interval that only touches an action's edge is outside.
 * @param {Array<{ start: number, end: number, ms?: number }>} intervals
 * @param {Array<[number, number]>} actions [start, end] on the intervals' clock
 * @param {number} vsync ms
 * @returns {{ failing: AttributedInterval[], outside: AttributedInterval[] }}
 */
export function attributeOverVsyncs(intervals, actions, vsync) {
  const failing = [];
  const outside = [];
  for (const iv of intervals) {
    const ms = iv.ms ?? iv.end - iv.start;
    if (!(ms > OVER_FACTOR * vsync)) continue;
    let action = null;
    let fromAction = null;
    let inside = false;
    for (let k = 0; k < actions.length; k++) {
      const [a0, a1] = actions[k];
      if (iv.start < a1 && iv.end > a0) {
        action = k;
        fromAction = 0;
        inside = true;
        break;
      }
      const d = iv.end <= a0 ? iv.end - a0 : iv.start - a1;
      if (fromAction === null || Math.abs(d) < Math.abs(fromAction)) {
        action = k;
        fromAction = d;
      }
    }
    const r = { start: iv.start, end: iv.end, ms, action, fromAction };
    (inside ? failing : outside).push(r);
  }
  return { failing, outside };
}
