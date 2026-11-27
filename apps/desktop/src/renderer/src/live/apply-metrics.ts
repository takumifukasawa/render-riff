// Per-apply timing samples for T09 (statistics/UI are built there). A small
// in-memory ring; optionally echoed to the console (VITE_APPLY_METRICS=1).

/** All `*At` fields are `performance.now()`-style ms timestamps in the renderer. */
export interface ApplySample {
  revision: number;
  outcome: ApplyOutcomeStatus;
  /** 'first' for the first apply after launch, 'continuous' for every later one. */
  phase: 'first' | 'continuous';
  /** Set when the WGSL came from the substitution test harness. */
  substitution: string | null;
  /** Apply pressed (controller entry). */
  pressedAt: number;
  compileSentAt: number;
  compileReturnedAt: number | null;
  /** WASM conversion inside the utility process. */
  convertMs: number | null;
  /** main <-> utility round trip (includes convertMs). */
  utilityRoundTripMs: number | null;
  /** renderer <-> main round trip as measured by preload (includes the two above). */
  ipcRoundTripMs: number | null;
  engineSentAt: number | null;
  engineReturnedAt: number | null;
  moduleMs: number | null;
  compilationInfoMs: number | null;
  pipelineMs: number | null;
  /** Submit of the first frame that used the new pipeline. */
  firstFrameAt: number | null;
  /** firstFrameAt - pressedAt when applied, else last known timestamp - pressedAt. */
  totalMs: number;
  /** Measure-run tag set by `ApplyMetrics.beginRun` at record time; absent outside a run. */
  runId?: string;
}

export type ApplyOutcomeStatus =
  'applied' | 'compile-failed' | 'gpu-failed' | 'host-error' | 'stale' | 'disposed';

/** A compile / GPU / host failure (the pass kept its previous pipeline, if it had one). */
export function isFailedApplyStatus(s: ApplyOutcomeStatus): boolean {
  return s === 'compile-failed' || s === 'gpu-failed' || s === 'host-error';
}
export type ApplyMetrics = {
  readonly ring: ApplySample[];
  runId: string | null;
  readonly listeners: Set<() => void>;
  readonly capacity: number;
  readonly echo: ((line: string, sample: ApplySample) => void) | null;
};

export function createApplyMetrics(
  capacity = 256,
  echo: ((line: string, sample: ApplySample) => void) | null = null,
): ApplyMetrics {
  const self: ApplyMetrics = {
    ring: [],
    runId: null,
    listeners: new Set<() => void>(),
    capacity,
    echo,
  };
  return self;
}

/** Tag every sample recorded from now on with `id` (a measure run). The run's 'first' sample is never evicted. */
export function beginRunApplyMetrics(self: ApplyMetrics, id: string): void {
  self.runId = id;
}

export function recordApplyMetrics(self: ApplyMetrics, s: ApplySample): void {
  if (self.runId !== null) s = { ...s, runId: self.runId };
  self.ring.push(s);
  if (self.ring.length > self.capacity) {
    const i = self.ring.findIndex((x) => !(x.runId === self.runId && x.phase === 'first'));
    self.ring.splice(i === -1 ? 0 : i, 1);
  }
  self.echo?.(formatSample(s), s);
  for (const l of [...self.listeners]) l();
}

/** Called after every `record`. Returns an unsubscribe function. */
export function subscribeApplyMetrics(self: ApplyMetrics, listener: () => void): () => void {
  self.listeners.add(listener);
  return () => self.listeners.delete(listener);
}

/** Oldest first. With `runId`, only that measure run's samples. */
export function samplesApplyMetrics(self: ApplyMetrics, runId?: string): ApplySample[] {
  return runId === undefined ? [...self.ring] : self.ring.filter((s) => s.runId === runId);
}

export function clearApplyMetrics(self: ApplyMetrics): void {
  self.ring.length = 0;
}

const ms = (v: number | null) => (v === null ? '-' : v.toFixed(2));

export function formatSample(s: ApplySample): string {
  const compile = s.compileReturnedAt === null ? null : s.compileReturnedAt - s.compileSentAt;
  return (
    `[apply-metrics] rev ${s.revision} ${s.phase} ${s.outcome}${s.substitution ? ` (SUBSTITUTION TEST: ${s.substitution})` : ''} ` +
    `total=${ms(s.totalMs)} compile=${ms(compile)} convert=${ms(s.convertMs)} ` +
    `utility=${ms(s.utilityRoundTripMs)} ipc=${ms(s.ipcRoundTripMs)} module=${ms(s.moduleMs)} ` +
    `info=${ms(s.compilationInfoMs)} pipeline=${ms(s.pipelineMs)} ` +
    `firstFrame=${s.firstFrameAt === null ? '-' : ms(s.firstFrameAt - s.pressedAt)}`
  );
}
