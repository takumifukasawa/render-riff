// Pure verdict logic of the stage-4 frame budget (A6, revised 2026-11-28). No I/O: the numbers go
// in, the verdict comes out, so it is unit-tested (budget-verdict.test.mjs).
//
// A6 (docs/plans/active/stage4-render-pipeline.md): game view, 1080p, 3 lanes + bloom + tonemap:
//   - frame interval p95 <= baseline row (stage 1 alone, same run) + 0.5 ms
//   - 0 intervals over 2 vsync in >= 30 s
//   - GPU busy time p95 <= half a frame (vsync / 2)
//   - frame span: recorded, not judged
// The scene-view-open row is judged on the game view's interval with the same rule.

export const TARGET = {
  intervalAboveBaselineMs: 0.5,
  over2Vsync: 0,
  gpuBusyFrameFraction: 0.5,
  minSampleSeconds: 30,
  // the sampled seconds are the sum of the intervals, a hair under the nominal window
  sampleToleranceSeconds: 0.5,
};

/**
 * @param {{
 *   intervalP95: number | null,   // ms, frame interval p95 of the row
 *   baselineP95: number | null,   // ms, frame interval p95 of the baseline row (same run)
 *   over2: number,                // intervals > 2 vsync
 *   gpuBusyP95: number | null,    // ms, null when not available
 *   vsync: number,                // ms
 *   sampledSeconds: number,       // seconds of intervals actually sampled
 *   judgeGpu?: boolean,           // false: GPU busy is reported only (default true)
 * }} m
 */
export function judgeRow(m) {
  const gpuLimit = TARGET.gpuBusyFrameFraction * m.vsync;
  const judgeGpu = m.judgeGpu ?? true;
  const intervalDelta =
    m.intervalP95 != null && m.baselineP95 != null ? m.intervalP95 - m.baselineP95 : null;
  const pass = {
    interval: intervalDelta == null ? null : intervalDelta <= TARGET.intervalAboveBaselineMs,
    over2: m.over2 <= TARGET.over2Vsync,
    gpu: !judgeGpu ? true : m.gpuBusyP95 == null ? null : m.gpuBusyP95 <= gpuLimit,
    duration: m.sampledSeconds >= TARGET.minSampleSeconds - TARGET.sampleToleranceSeconds,
  };
  const failed = Object.entries(pass)
    .filter(([, v]) => v === false)
    .map(([k]) => k);
  const unknown = Object.entries(pass)
    .filter(([, v]) => v === null)
    .map(([k]) => k);
  const ok = failed.length === 0 && unknown.length === 0;
  return { pass, intervalDelta, gpuLimit, failed, unknown, ok };
}
