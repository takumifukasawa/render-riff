// Types for scripts/frame-trace.mjs (CS06; imported by the e2e specs).
export type FrameTraceTick = {
  /** rAF timestamp (wall clock ms). */
  t: number;
  /** The host tick callback's start / end (wall clock ms). */
  start: number;
  end: number;
  /** ms spent in getCurrentTexture during this tick. */
  gct: number;
  /** ms spent in queue.submit during this tick. */
  submit: number;
  /** Wall clock when onSubmittedWorkDone resolved for this tick's last submit; null = no submit. */
  gpuDone: number | null;
  /** performance.memory.usedJSHeapSize at the tick's end; null when unavailable. */
  heap: number | null;
  /** Where the tick's time went, parts >= 1 ms (frame-trace.ts in the renderer). */
  phases?: Record<string, number>;
};
export type LongFrameScript = { invoker: string; source?: string; duration: number };
export type LongFrame = {
  start: number;
  duration: number;
  blocking: number;
  scripts: LongFrameScript[];
};
export type FrameTrace = {
  ticks: FrameTraceTick[];
  /** Main-thread stalls seen by the stall detector: [start, ms] (wall clock). */
  stalls: Array<[number, number]>;
  longFrames: LongFrame[];
  /** Port messages received: [wall clock, kind]. */
  messages: Array<[number, string]>;
};
export type Verdict = 'app-tick' | 'main-thread' | 'gpu' | 'drawable' | 'no-frame' | 'unknown';
export type Explained = {
  ms: number;
  verdict: Verdict;
  tickMs?: number;
  stallMs?: number;
  gpuMs?: number | null;
  gctMs?: number;
  heapDropMB?: number;
  phases?: Record<string, number>;
  messages: string[];
  longFrames: LongFrame[];
};
export function explainInterval(
  trace: FrameTrace,
  iv: { start: number; end: number },
  vsync: number,
): Explained;
export function explainOverVsyncs(
  trace: FrameTrace,
  vsync: number,
): Array<Explained & { start: number; end: number }>;
export function summarizeVerdicts(xs: Array<{ verdict: Verdict }>): Record<string, number>;
export function describeExplained(
  x: Explained & { start: number },
  t0: number,
): Record<string, unknown>;
