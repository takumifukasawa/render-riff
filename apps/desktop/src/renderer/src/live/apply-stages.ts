// Stage decomposition of an apply sample (spec stage-1 acceptance item 7).
//
// "apply pressed" = controller.apply() entry (Cmd/Ctrl+Enter handler).
// "first frame"   = the moment right after `queue.submit()` of the first rAF frame whose
//                   compute/render pass used the new pipeline (Engine ApplyResult
//                   timings.firstFrameAt). GPU execution / display scan-out afterwards is
//                   NOT included (cheap and stable; the frame loop is the same for every apply).
//
// Stages (ms, all measured; the first four + frame do not overlap):
//   convert  GLSL -> WGSL inside the utility process (WASM, measured there)
//   ipc      renderer -> main -> utility -> main -> renderer round trip, minus convert
//   module   createShaderModule + getCompilationInfo()
//   pipeline createComputePipelineAsync
//   frame    wait from "pipeline ready" until the first frame using it is submitted
//   total    pressed -> first frame (also contains small renderer-side gaps, so it is a bit
//            larger than the sum of the stages)
import type { ApplySample } from './apply-metrics';
import { summarize, type Summary } from './stats';

export const STAGES = ['convert', 'ipc', 'module', 'pipeline', 'frame', 'total'] as const;
export type Stage = (typeof STAGES)[number];
export type StageValues = Record<Stage, number>;
export type PhaseSummary = Record<Stage, Summary>;

const nn = (v: number) => Math.max(0, v);

/** Stage values of a sample that reached its first frame; null otherwise. */
export function stagesOf(s: ApplySample): StageValues | null {
  if (s.outcome !== 'applied' || s.firstFrameAt === null || s.engineSentAt === null) return null;
  const convert = s.convertMs ?? 0;
  const ipc = nn((s.ipcRoundTripMs ?? s.utilityRoundTripMs ?? 0) - convert);
  const module = (s.moduleMs ?? 0) + (s.compilationInfoMs ?? 0);
  const pipeline = s.pipelineMs ?? 0;
  const frame = nn(s.firstFrameAt - s.engineSentAt - module - pipeline);
  return { convert, ipc, module, pipeline, frame, total: s.totalMs };
}

export function summarizeSamples(samples: readonly ApplySample[]): PhaseSummary {
  const stages = samples.map(stagesOf).filter((v): v is StageValues => v !== null);
  return Object.fromEntries(
    STAGES.map((st) => [st, summarize(stages.map((v) => v[st]))]),
  ) as PhaseSummary;
}

export function summarizeByPhase(
  samples: readonly ApplySample[],
): Record<ApplySample['phase'], PhaseSummary> {
  return {
    first: summarizeSamples(samples.filter((s) => s.phase === 'first')),
    continuous: summarizeSamples(samples.filter((s) => s.phase === 'continuous')),
  };
}

export function formatMs(v: number | null): string {
  if (v === null) return '-';
  if (v < 10) return v.toFixed(2);
  if (v < 100) return v.toFixed(1);
  return v.toFixed(0);
}

export interface ReadoutRow {
  stage: Stage;
  /** Latest applied sample (any phase). */
  last: string;
  /** Continuous edits only. */
  median: string;
  p95: string;
  count: number;
}

/** Operator readout: last sample + median/p95 per stage over continuous edits. */
export function readoutRows(samples: readonly ApplySample[]): ReadoutRow[] {
  const lastStages = [...samples]
    .reverse()
    .map(stagesOf)
    .find((v) => v !== null);
  const cont = summarizeByPhase(samples).continuous;
  return STAGES.map((stage) => ({
    stage,
    last: formatMs(lastStages ? lastStages[stage] : null),
    median: formatMs(cont[stage].median),
    p95: formatMs(cont[stage].p95),
    count: cont[stage].count,
  }));
}
