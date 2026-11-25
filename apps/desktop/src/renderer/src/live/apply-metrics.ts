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

export class ApplyMetrics {
  private readonly ring: ApplySample[] = [];

  constructor(
    readonly capacity = 256,
    private readonly echo: ((line: string, sample: ApplySample) => void) | null = null,
  ) {}

  private runId: string | null = null;
  private readonly listeners = new Set<() => void>();

  /** Tag every sample recorded from now on with `id` (a measure run). The run's 'first' sample is never evicted. */
  beginRun(id: string): void {
    this.runId = id;
  }

  record(s: ApplySample): void {
    if (this.runId !== null) s = { ...s, runId: this.runId };
    this.ring.push(s);
    if (this.ring.length > this.capacity) {
      const i = this.ring.findIndex((x) => !(x.runId === this.runId && x.phase === 'first'));
      this.ring.splice(i === -1 ? 0 : i, 1);
    }
    this.echo?.(formatSample(s), s);
    for (const l of [...this.listeners]) l();
  }

  /** Called after every `record`. Returns an unsubscribe function. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Oldest first. With `runId`, only that measure run's samples. */
  samples(runId?: string): ApplySample[] {
    return runId === undefined ? [...this.ring] : this.ring.filter((s) => s.runId === runId);
  }

  clear(): void {
    this.ring.length = 0;
  }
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
