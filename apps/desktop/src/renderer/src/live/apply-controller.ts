// Apply pipeline (no React): edited GLSL -> compiler host -> WGSL -> Engine,
// with diagnostics for the editor. Only the latest revision may change what the
// user sees: every await is followed by a revision check, and anything stale is
// dropped (no diagnostics update, no engine call).
//
//   apply(text)
//     revision = gate.issue(); supersede(revision) -- the engine's "latest" moves now, so an
//                                                    older build can't go live even if this
//                                                    revision never reaches the engine
//     compile(text, revision)            -- Naga diagnostics? show them, stop (visuals keep running)
//                                           host error / IPC rejection? 'host-error', stage Host
//     engine.applyCompute(wgsl, revision) -- WebGPU messages / pipeline error? back-map and show
//     success                            -- clear diagnostics
import type { CompileResult } from '@render-riff/shader-compiler-wasm/types';
import type { CompileRequest, CompileResponse } from '../../../shared/compiler-protocol';
import {
  createRevisionGate,
  issueRevisionGate,
  acceptRevisionGate,
} from '../../../shared/revision-gate';
import type { EditorDiagnostic } from '../editor/diagnostics';
import { fromCompilerDiagnostic } from '../functions/diagnostics';
import { deviceLostText, type ApplyResult } from '../engine/engine';
import {
  ApplyMetrics,
  type ApplyOutcomeStatus,
  type ApplySample,
  createApplyMetrics,
  recordApplyMetrics,
} from './apply-metrics';
import { backmapWebGpuMessage } from './wgsl-backmap';
import { substituteWgsl, type Substitution, type SubstitutionKind } from './wgsl-substitution';

export interface ApplyControllerDeps {
  compile: (req: CompileRequest) => Promise<CompileResponse>;
  applyCompute: (wgsl: string, revision: number) => Promise<ApplyResult>;
  /** Engine.supersede('compute', revision): called synchronously when a revision is issued. */
  supersede: (revision: number) => void;
  /** Called with the full list for the current revision (an empty list clears). */
  onDiagnostics: (list: readonly EditorDiagnostic[]) => void;
  sketchPath: string;
  /** Path shown in the diagnostics panel. */
  displayPath: string;
  fragmentId?: string;
  now?: () => number;
  metrics?: ApplyMetrics;
  log?: Pick<Console, 'info' | 'warn'>;
}

export interface ApplyOptions {
  /** Dev/test only: mutate the compiled WGSL (see wgsl-substitution.ts). */
  substitution?: SubstitutionKind;
  /**
   * Dev/test only: called synchronously right after the WGSL was handed to the
   * engine (applyCompute called, build in flight). E2E uses it to issue a newer
   * revision while this one is building in the engine.
   */
  afterEngineCall?: () => void;
}

export interface ApplyOutcome {
  revision: number;
  status: ApplyOutcomeStatus;
  /** What was shown (empty on success); `null` when stale (nothing shown). */
  diagnostics: readonly EditorDiagnostic[] | null;
  substitution: SubstitutionKind | null;
  sample: ApplySample;
}

const SUBSTITUTION_LABEL = '[substitution test] ';

/** WebGPU compilation messages + pipeline error -> editor diagnostics. */
export function webGpuDiagnostics(
  result: Pick<ApplyResult, 'messages' | 'pipelineError'>,
  compiled: { wgsl: string; map: CompileResult['map'] },
  path: string,
  fragmentId: string,
): EditorDiagnostic[] {
  const out: EditorDiagnostic[] = [];
  for (const m of result.messages) {
    if (m.type !== 'error') continue;
    const b = backmapWebGpuMessage(m, compiled, fragmentId);
    const wgsl: EditorDiagnostic['wgsl'] = { text: compiled.wgsl };
    if (b.wgslRange) wgsl.range = b.wgslRange;
    if (b.line !== null && b.column !== null) wgsl.position = { line: b.line, column: b.column };
    out.push({ path, stage: 'WebGPU', message: m.message, range: b.range, wgsl });
  }
  const pe = result.pipelineError;
  // The shader-module validation error ("Error while parsing WGSL: ...") restates the
  // compilation messages; show it only when there are none.
  if (pe && !(pe.kind === 'validation' && out.length > 0)) {
    const message = pe.reason ? `${pe.message} (${pe.reason})` : pe.message;
    const stage = pe.kind === 'validation' ? 'WebGPU' : 'Pipeline';
    out.push({ path, stage, message, range: null, wgsl: { text: compiled.wgsl } });
  }
  return out;
}

export function createApplyController(deps: ApplyControllerDeps) {
  const fragmentId = deps.fragmentId ?? 'acceleration';
  const now = deps.now ?? (() => performance.now());
  const metrics = deps.metrics ?? createApplyMetrics();
  const log = deps.log ?? console;
  const gate = createRevisionGate();
  const target = `${deps.sketchPath}\u0000${fragmentId}`;
  const path = deps.displayPath;
  let shown: readonly EditorDiagnostic[] = [];
  let applyCount = 0;

  async function apply(text: string, opts: ApplyOptions = {}): Promise<ApplyOutcome> {
    const pressedAt = now();
    const revision = issueRevisionGate(gate, target);
    deps.supersede(revision);
    const substitution = opts.substitution ?? null;
    const sample: ApplySample = {
      revision,
      outcome: 'stale',
      phase: applyCount++ === 0 ? 'first' : 'continuous',
      substitution,
      pressedAt,
      compileSentAt: pressedAt,
      compileReturnedAt: null,
      convertMs: null,
      utilityRoundTripMs: null,
      ipcRoundTripMs: null,
      engineSentAt: null,
      engineReturnedAt: null,
      moduleMs: null,
      compilationInfoMs: null,
      pipelineMs: null,
      firstFrameAt: null,
      totalMs: 0,
    };
    const latest = () => acceptRevisionGate(gate, target, revision);
    const finish = (
      status: ApplyOutcomeStatus,
      diagnostics: readonly EditorDiagnostic[] | null,
    ): ApplyOutcome => {
      sample.outcome = status;
      const end =
        sample.firstFrameAt ?? sample.engineReturnedAt ?? sample.compileReturnedAt ?? now();
      sample.totalMs = end - pressedAt;
      recordApplyMetrics(metrics, sample);
      if (diagnostics) {
        shown = diagnostics;
        deps.onDiagnostics(diagnostics);
      }
      return { revision, status, diagnostics, substitution, sample };
    };
    const label = (list: EditorDiagnostic[]) =>
      substitution ? list.map((d) => ({ ...d, message: SUBSTITUTION_LABEL + d.message })) : list;

    const hostError = (message: string) =>
      finish('host-error', [
        { path, stage: 'Host', message: `compiler host: ${message}`, range: null },
      ]);

    sample.compileSentAt = now();
    let res: CompileResponse;
    try {
      res = await deps.compile({
        sketchPath: deps.sketchPath,
        fragmentId,
        code: text,
        revision,
      });
    } catch (e) {
      // The IPC itself failed (main process gone, channel closed, handler threw).
      sample.compileReturnedAt = now();
      if (!latest()) return finish('stale', null);
      return hostError(e instanceof Error ? e.message : String(e));
    }
    sample.compileReturnedAt = now();
    sample.convertMs = res.timing.convertMs;
    sample.utilityRoundTripMs = res.timing.utilityRoundTripMs;
    sample.ipcRoundTripMs = res.timing.ipcRoundTripMs;
    if (res.revision !== revision || !latest()) return finish('stale', null);

    if (!res.result) return hostError(res.hostError ?? 'no result');
    const compiled = res.result;
    if (compiled.diagnostics.length > 0 || compiled.wgsl === null) {
      const list = compiled.diagnostics.map((d) => fromCompilerDiagnostic(d, path, fragmentId));
      if (list.length === 0)
        list.push({ path, stage: 'Write', message: 'no WGSL produced', range: null });
      return finish('compile-failed', list);
    }

    let wgsl = compiled.wgsl;
    if (substitution) {
      let s: Substitution;
      try {
        s = substituteWgsl(substitution, { wgsl, map: compiled.map }, fragmentId);
      } catch (e) {
        return finish('gpu-failed', [
          { path, stage: 'Pipeline', message: SUBSTITUTION_LABEL + String(e), range: null },
        ]);
      }
      log.info(`[apply] rev ${revision} SUBSTITUTION TEST (${substitution}): ${s.description}`);
      wgsl = s.wgsl;
    }

    sample.engineSentAt = now();
    const building = deps.applyCompute(wgsl, revision);
    opts.afterEngineCall?.();
    const r = await building;
    sample.engineReturnedAt = now();
    sample.moduleMs = r.timings.moduleMs;
    sample.compilationInfoMs = r.timings.compilationInfoMs;
    sample.pipelineMs = r.timings.pipelineMs;
    sample.firstFrameAt = r.timings.firstFrameAt;
    if (!latest()) return finish('stale', null);
    switch (r.status) {
      case 'applied':
        return finish('applied', []);
      case 'stale':
        return finish('stale', null);
      case 'disposed':
        // Device lost: say so and drop the stale list (the engine cannot recover).
        // Plain dispose (app teardown): nothing to show.
        if (!r.deviceLost) return finish('disposed', null);
        return finish('disposed', [
          { path, stage: 'WebGPU', message: deviceLostText(r.deviceLost), range: null },
        ]);
      case 'failed': {
        const list = webGpuDiagnostics(r, { wgsl, map: compiled.map }, path, fragmentId);
        if (list.length === 0) {
          list.push({
            path,
            stage: 'WebGPU',
            message: 'pipeline failed',
            range: null,
            wgsl: { text: wgsl },
          });
        }
        return finish('gpu-failed', label(list));
      }
    }
  }

  /** The list most recently shown (for the latest revision that produced one). */
  const diagnostics = () => shown;

  return { apply, diagnostics, metrics };
}

export type ApplyController = ReturnType<typeof createApplyController>;
