// `npm run measure` runner (VITE_RENDER_RIFF_MEASURE=N): 1 first + N continuous applies,
// a distinct valid acceleration body per apply so every apply is a real recompile, then the
// result is printed as a `[measure-result]` console line that the main process writes to
// disk (RENDER_RIFF_MEASURE_OUT) before quitting. See docs/references/apply-latency.md.
import { encodeMeasureLine } from '../../../shared/measure-protocol';
import type { ApplyOutcome } from './apply-controller';
import type { ApplySample } from './apply-metrics';
import { stagesOf, summarizeByPhase, type PhaseSummary } from './apply-stages';

export const MEASURE_COUNT = Number(import.meta.env['VITE_RENDER_RIFF_MEASURE'] ?? 0) || 0;

/** A valid acceleration body whose WGSL text and constant differ for every `i`. */
export function accelBody(i: number): string {
  const k = (0.5 + 0.001 * i).toFixed(3);
  return `vec3 acceleration(vec3 position, vec3 velocity, float time) {
    float k = ${k};
    vec3 swirl = vec3(-position.z, 0.0, position.x) * k;
    return swirl - velocity * 0.1;
}
`;
}

/** Bodies for 1 first + `count` continuous applies, pairwise distinct. */
export function accelBodies(count: number): string[] {
  return Array.from({ length: count + 1 }, (_, i) => accelBody(i));
}

export interface MeasureMeta {
  electron?: string;
  chrome?: string;
  particleCount?: number;
  requested: number;
  /** Average rendered frames per second over the whole run (first apply start to last settle). */
  avgFps?: number | null;
  runId?: string;
}

export interface MeasureResult extends MeasureMeta {
  /** ISO timestamp (renderer clock). */
  date: string;
  failed: number;
  first: PhaseSummary;
  continuous: PhaseSummary;
  raw: { rev: number; phase: ApplySample['phase']; outcome: string; stages: unknown }[];
}

export function buildMeasureResult(
  samples: readonly ApplySample[],
  meta: MeasureMeta,
): MeasureResult {
  const by = summarizeByPhase(samples);
  return {
    ...meta,
    date: new Date().toISOString(),
    failed: samples.filter((s) => s.outcome !== 'applied').length,
    first: by.first,
    continuous: by.continuous,
    raw: samples.map((s) => ({
      rev: s.revision,
      phase: s.phase,
      outcome: s.outcome,
      stages: stagesOf(s),
    })),
  };
}

export interface MeasureDeps {
  apply: (text: string) => Promise<ApplyOutcome>;
  frames: () => number;
  /** Tag later samples with `id` (ApplyMetrics.beginRun). */
  beginRun: (id: string) => void;
  /** Only the samples tagged with `id`. */
  samples: (runId: string) => ApplySample[];
  now?: () => number;
  meta: () => Omit<MeasureMeta, 'requested'>;
  print?: (line: string) => void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFrames(frames: () => number, n: number): Promise<void> {
  const start = frames();
  for (let i = 0; i < 1000 && frames() < start + n; i++) await sleep(10);
}

/** Runs 1 + `count` applies and prints the result line. */
export async function runMeasure(deps: MeasureDeps, count: number): Promise<MeasureResult> {
  // Steady state first: the engine must be rendering before the first apply is timed.
  await waitFrames(deps.frames, 60);
  const runId = `measure-${Date.now().toString(36)}`;
  deps.beginRun(runId);
  const now = deps.now ?? (() => performance.now());
  const t0 = now();
  const f0 = deps.frames();
  const bodies = accelBodies(count);
  for (let i = 0; i <= count; i++) {
    const out = await deps.apply(bodies[i]!);
    if (out.status !== 'applied') console.warn(`[measure] apply ${i} -> ${out.status}`);
    await waitFrames(deps.frames, 15); // settle so applies do not overlap
  }
  const seconds = (now() - t0) / 1000;
  const avgFps = seconds > 0 ? (deps.frames() - f0) / seconds : null;
  const result = buildMeasureResult(deps.samples(runId), {
    ...deps.meta(),
    requested: count,
    avgFps,
    runId,
  });
  (deps.print ?? ((l) => console.log(l)))(encodeMeasureLine(result));
  return result;
}
