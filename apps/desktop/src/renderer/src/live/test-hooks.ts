// Test hook for E2E (T10 Playwright) and dev verification. Installed ONLY when
// the renderer is built/served with VITE_RENDER_RIFF_TEST_HOOKS=1 (or the
// self-test flag below); never present otherwise.
//
//   window.__renderRiffTest = {
//     apply(text, { substitution? })  load `text` into the editor, then apply it
//     diagnostics()                   current EditorDiagnostic[]
//     underlines()                    texts under the editor's error underlines (DOM)
//     engineStats()                   Engine.getStats()
//     readParticles(n)                first n particles as plain floats
//     metrics()                       apply timing ring (see apply-metrics.ts)
//     functions.*                     editable-function registry: list / active / select / text / dirty / apply(id, text) / diagnostics (T309)
//     graph.*                         render graph: json / setResolution / version / probe (debug
//                                     tap on a known input) / compareCanvas (T404, host/graph-test-hook.ts)
//     capture.frames()                read-only copy of the capture frame log (S09): one entry per
//                                     frame delivered to the renderer, live and recorded alike
//   }
//
// VITE_RENDER_RIFF_SELFTEST=1 additionally runs the scripted scenario in
// dev-selftest.ts once the engine is running and logs `[selftest] ...` lines.
//
// T403: these hooks are in-process dev / test infrastructure, NOT part of the UI <-> engine
// protocol (host/protocol.ts): they reach the engine side directly (host/boot.ts
// getEngineService) so the e2e can race applies (`afterEngineCall`) and read particles. T411
// splits them per window.
import type { EditorDiagnostic } from '../editor/diagnostics';
import type { EngineStats } from '../engine';
import { getEngineService } from '../host/boot';
import { graphTestHook, type GraphTestHook } from '../host/graph-test-hook';
import type { ApplyOptions, ApplyOutcome } from './apply-controller';
import type { ApplySample } from './apply-metrics';
import { getCaptureSource } from '../capture/shared-sources';
import type { CaptureInputKind } from '../../../shared/capture';

/** One frame as delivered to the renderer (decoded by the shared input adapter). */
export interface CaptureLogEntry {
  id: number;
  source: CaptureInputKind;
  /** Section names present in the frame (rgb, depth, confidence, personMask, ...). */
  sections: string[];
  /** Renderer clock (performance.now) at delivery. */
  at: number;
}
const CAPTURE_LOG_MAX = 20_000;

/** Editable-function switching (T309): the editor's registry and per-function state. */
export interface FunctionsHook {
  list(): { id: string; label: string; sketch: string; file: string }[];
  active(): string;
  select(id: string): void;
  /** The function's editor text (null before its first load). */
  text(id: string): string | null;
  dirty(): string[];
  /** Apply `text` to function `id` (compile + swap), whichever function is active. */
  apply(id: string, text: string): Promise<{ status: string; diagnostics: number | null }>;
  diagnostics(id: string): readonly EditorDiagnostic[];
}

export interface RenderRiffTestHook {
  apply(text: string, opts?: ApplyOptions): Promise<ApplyOutcome>;
  diagnostics(): readonly EditorDiagnostic[];
  underlines(): string[];
  engineStats(): EngineStats;
  readParticles(n: number): Promise<number[]>;
  metrics(): ApplySample[];
  capture: { frames(): CaptureLogEntry[] };
  functions?: FunctionsHook;
  graph: GraphTestHook;
  /**
   * T409: apply `text` to `post.grade` / `post.fullpass` on the engine side (the editor path
   * without the editor): status, diagnostics, and the apply latency (key press -> first frame).
   */
  userPass: {
    apply(
      id: string,
      text: string,
    ): Promise<{
      status: string;
      diagnostics: EditorDiagnostic[] | null;
      totalMs: number;
      /** Phase times of the apply (ms): compile round trip, WASM convert, module, compilation info, pipeline, press -> swap. */
      phases: Record<string, number | null>;
    }>;
  };
  /** Last-good persistence (T410): resolves once the saved document was applied at start. */
  lastGood: { restored(): Promise<void> };
}

declare global {
  interface Window {
    __renderRiffTest?: RenderRiffTestHook;
  }
}

export const TEST_HOOKS_ENABLED =
  import.meta.env['VITE_RENDER_RIFF_TEST_HOOKS'] === '1' ||
  import.meta.env['VITE_RENDER_RIFF_SELFTEST'] === '1';
export const SELFTEST_ENABLED = import.meta.env['VITE_RENDER_RIFF_SELFTEST'] === '1';

/** Error-underlined texts in the editor, adjacent mark spans joined. */
export function readUnderlines(root: ParentNode = document): string[] {
  const out: string[] = [];
  let prev: Element | null = null;
  for (const el of root.querySelectorAll('.cm-lintRange-error')) {
    const text = el.textContent ?? '';
    if (prev && prev.nextSibling === el) out[out.length - 1] += text;
    else out.push(text);
    prev = el;
  }
  return out;
}

export function installTestHooks(deps: {
  /** UI side: show the stage-1 text in the editor (when that function is shown). */
  adopt: (text: string) => void;
  functions?: FunctionsHook;
}): () => void {
  const service = getEngineService();
  const ctl = service?.controller;
  if (!service || !ctl) return () => {};
  const engine = service.engine;
  const log: CaptureLogEntry[] = [];
  const unsubs: Array<() => void> = [];
  for (const kind of ['live', 'recorded'] as const) {
    const src = getCaptureSource(kind);
    if (!src) continue;
    unsubs.push(
      src.onFrame((f) => {
        log.push({
          id: f.meta.frameId,
          source: f.source,
          sections: f.sections.map((x) => x.name),
          at: performance.now(),
        });
        if (log.length > CAPTURE_LOG_MAX) log.splice(0, log.length - CAPTURE_LOG_MAX);
      }),
    );
  }
  const hook: RenderRiffTestHook = {
    capture: { frames: () => log.slice() },
    apply: (text, opts) => {
      deps.adopt(text);
      return ctl.apply(text, opts);
    },
    diagnostics: () => ctl.diagnostics(),
    underlines: () => readUnderlines(),
    engineStats: () => engine.getStats(),
    readParticles: async (n) => [...(await engine.readParticles(n))],
    metrics: () => ctl.metrics.samples(),
    graph: graphTestHook(engine.host),
    userPass: {
      apply: async (id, text) => {
        const o = await service.userPasses?.apply(id, text);
        if (!o) throw new Error(`no user pass ${id} (compiler unavailable?)`);
        return {
          status: o.status,
          diagnostics: o.diagnostics ? [...o.diagnostics] : null,
          totalMs: o.sample.totalMs,
          phases: {
            compileRoundTrip: o.sample.compileReturnedAt! - o.sample.compileSentAt,
            convertMs: o.sample.convertMs,
            moduleMs: o.sample.moduleMs,
            compilationInfoMs: o.sample.compilationInfoMs,
            pipelineMs: o.sample.pipelineMs,
            engineMs: o.sample.engineReturnedAt! - o.sample.engineSentAt!,
            swapWaitMs: o.sample.firstFrameAt! - o.sample.engineReturnedAt!,
          },
        };
      },
    },
    lastGood: { restored: () => service.restored },
    ...(deps.functions ? { functions: deps.functions } : {}),
  };
  window.__renderRiffTest = hook;
  return () => {
    for (const u of unsubs) u();
    if (window.__renderRiffTest === hook) delete window.__renderRiffTest;
  };
}
