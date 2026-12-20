// CS06: explain a dropped output frame (a host tick interval spanning 3+ vsyncs) from a frame trace
// recorded in the output process by the test hooks (`timing.trace*`, apps/desktop/src/renderer/src/
// live/frame-trace.ts). All times are the output page's wall clock (performance.timeOrigin + ms).
//
// Verdicts, first match wins:
//   app-tick    the host tick callback at the interval start ran longer than 1 vsync (our frame work)
//   main-thread the main thread was blocked inside the interval (stall detector: another task, GC,
//               a port message handler); app side (GC included: our allocations)
//   gpu         the frame before the gap finished on the GPU more than 2 vsyncs after its submit
//               (our GPU work, or the GPU shared with other apps: look at the GPU time of that frame)
//   drawable    getCurrentTexture blocked (> half a vsync) in the tick at either end: no free drawable
//               (compositor / window server back-pressure)
//   no-frame    none of the above: the main thread was free and nothing waited, the rAF was simply
//               not delivered (compositor / display / OS)
//   unknown     the trace does not have the ticks bounding the interval
import { OVER_FACTOR, intervalsOfTicks } from './vsync.mjs';

const EPS = 0.01;
const overlaps = (a0, a1, b0, b1) => a0 < b1 && a1 > b0;

/**
 * @param {import('./frame-trace.d.mts').FrameTrace} trace
 * @param {{ start: number, end: number }} iv
 * @param {number} vsync
 */
export function explainInterval(trace, iv, vsync) {
  const i = trace.ticks.findIndex((t) => Math.abs(t.t - iv.start) < EPS);
  const j = trace.ticks.findIndex((t) => Math.abs(t.t - iv.end) < EPS);
  const ms = iv.end - iv.start;
  const messages = trace.messages.filter(([at]) => at > iv.start && at < iv.end).map(([, k]) => k);
  const longFrames = trace.longFrames.filter((f) =>
    overlaps(f.start, f.start + f.duration, iv.start, iv.end),
  );
  if (i < 0 || j < 0) return { ms, verdict: 'unknown', messages, longFrames };
  const prev = trace.ticks[i];
  const next = trace.ticks[j];
  const tickMs = prev.end - prev.start;
  // the part of each stall inside the interval
  let stallMs = 0;
  for (const [s, d] of trace.stalls) {
    if (!overlaps(s, s + d, iv.start, iv.end)) continue;
    stallMs = Math.max(stallMs, Math.min(s + d, iv.end) - Math.max(s, iv.start));
  }
  const gpuMs = prev.gpuDone === null ? null : prev.gpuDone - prev.end;
  const gctMs = Math.max(prev.gct, next.gct);
  let heapDropMB = 0;
  for (let k = Math.max(1, i); k <= j; k++) {
    const a = trace.ticks[k - 1].heap;
    const b = trace.ticks[k].heap;
    if (a !== null && b !== null && a > b) heapDropMB = Math.max(heapDropMB, (a - b) / 1e6);
  }
  let verdict = 'no-frame';
  if (tickMs > vsync) verdict = 'app-tick';
  else if (stallMs > vsync) verdict = 'main-thread';
  else if (gpuMs !== null && gpuMs > 2 * vsync) verdict = 'gpu';
  else if (gctMs > vsync / 2) verdict = 'drawable';
  return {
    ms,
    verdict,
    tickMs,
    stallMs,
    gpuMs,
    gctMs,
    heapDropMB,
    phases: prev.phases ?? {},
    messages,
    longFrames,
  };
}

/** Explains every interval of the trace's ticks spanning 3+ vsyncs (> OVER_FACTOR x vsync). */
export function explainOverVsyncs(trace, vsync) {
  return intervalsOfTicks(trace.ticks.map((t) => t.t))
    .filter((iv) => iv.ms > OVER_FACTOR * vsync)
    .map((iv) => ({ start: iv.start, end: iv.end, ...explainInterval(trace, iv, vsync) }));
}

/** Count per verdict. */
export function summarizeVerdicts(xs) {
  const out = {};
  for (const x of xs) out[x.verdict] = (out[x.verdict] ?? 0) + 1;
  return out;
}

/** One log-friendly line per explained interval (numbers rounded, offsets from t0). */
export function describeExplained(x, t0) {
  const r = (v) => (v === null || v === undefined ? null : +v.toFixed(1));
  return {
    at: r(x.start - t0),
    wall: +x.start.toFixed(1),
    ms: r(x.ms),
    verdict: x.verdict,
    tick: r(x.tickMs),
    stall: r(x.stallMs),
    gpu: r(x.gpuMs),
    gct: r(x.gctMs),
    heapDropMB: r(x.heapDropMB),
    phases: Object.fromEntries(Object.entries(x.phases ?? {}).map(([k, v]) => [k, r(v)])),
    messages: x.messages,
    longFrames: x.longFrames.map((f) => ({
      at: r(f.start - t0),
      ms: r(f.duration),
      scripts: f.scripts
        .slice()
        .sort((a, b) => b.duration - a.duration)
        .slice(0, 3)
        .map((s) => `${s.invoker} ${r(s.duration)}`),
    })),
  };
}
