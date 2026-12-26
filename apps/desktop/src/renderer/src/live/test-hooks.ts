// Test hook for E2E (T10 Playwright) and dev verification. Installed ONLY when
// the renderer is built/served with VITE_RENDER_RIFF_TEST_HOOKS=1 (or the
// self-test flag below); never present otherwise.
//
// T411: one hook per window, both named `window.__renderRiffTest`.
//   OUTPUT window (`installOutputTestHooks`, live/output-test-hooks.ts): apply / diagnostics / engineStats / readParticles /
//     metrics / capture / graph / userPass / lastGood / timing (the engine side, in-process).
//   EDITOR window (`installEditorTestHooks`): functions / underlines / adopt (the editor's
//     registry, sessions and DOM; `functions.apply` goes through the protocol like the editor).
//   The e2e fixture (e2e/fixtures.ts) evaluates each member in the window that has it.
//
//   window.__renderRiffTest = {
//     apply(text, { substitution? })  apply `text` to the stage-1 function (the fixture first
//                                     puts it in the editor with `adopt`)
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
// protocol (host/protocol.ts): the output one reaches the engine side directly
// (host/output-boot.ts getEngineService) so the e2e can race applies (`afterEngineCall`) and
// read particles.
import type { MaterialsStats } from '../host/material-files';
import type { SdfPairsStats } from '../host/sdf-material-pairs';
import type { PostPassesStats } from '../host/post-passes';
import type { ProbeRecord } from '../scripts/test-probe';
import type { EditorDiagnostic } from '../editor/diagnostics';
import type { EngineStats } from '../engine';
import type { GraphTestHook } from '../host/graph-test-hook';
import type { ApplyOptions, ApplyOutcome } from './apply-controller';
import type { ApplySample } from './apply-metrics';
import type { CaptureInputKind } from '../../../shared/capture';
import type {
  OverridePatch,
  Scene,
  SceneLayer,
  SceneOp,
  ScriptRunnerStatus,
} from '@render-riff/scene';
import type { ScriptsStateEvent } from '../host/protocol';
import type { SceneTabOutputStats } from '../host/scene-tab-output';
import type { GameTabOutputStats } from '../host/game-tab-output';

/** SC01: what a window holds of the scene document (plain copies). */
export interface SceneStateView {
  name: string | null;
  scene: Scene;
  runtime: Scene;
  /** Editor: last batch sent; output: last batch applied (null before a snapshot). */
  seq: number | null;
  /** Output: where its scene came from (`none` / `last-good` / `editor`). */
  source?: string;
  /** Editor: how the scene was loaded (`file` / `created` / `last-good` / `default` / `empty`). */
  origin?: string;
  canUndo?: boolean;
  canRedo?: boolean;
  /** Editor: undo steps recorded (R412: a drag is exactly one). */
  undoDepth?: number;
}

/** SC01: the editor's scene document (EDITOR window) / the output's mirror (OUTPUT window). */
export interface SceneTestHook {
  /** Null until the scene was loaded (editor) / always present (output). */
  state(): SceneStateView | null;
  /** EDITOR only: the edit API the UI will use. */
  apply?(ops: SceneOp[], layer?: SceneLayer): void;
  begin?(label: string, coalesce?: boolean): void;
  commit?(): void;
  undo?(): boolean;
  redo?(): boolean;
  /** EDITOR only: save now (resolves when written). */
  flush?(): Promise<void>;
  /** EDITOR only (M4R): select these entities (the Hierarchy selects one at a time). */
  select?(ids: readonly string[]): void;
  /** EDITOR only (PB03): open `scenes/<name>.scene.json` like a Project panel double-click. */
  open?(relPath: string): Promise<{ ok: true; name: string } | { ok: false; reason: string }>;
}

/** One frame as delivered to the renderer (decoded by the shared input adapter). */
export interface CaptureLogEntry {
  id: number;
  source: CaptureInputKind;
  /** Section names present in the frame (rgb, depth, confidence, personMask, ...). */
  sections: string[];
  /** Renderer clock (performance.now) at delivery. */
  at: number;
}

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
  /** EDITOR window only: show `text` as the stage-1 function's editor text (when it is shown). */
  adopt?(text: string): void;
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
  /**
   * T411 (A11 / A12): host frame timestamps (rAF time of every host tick, ms) over the next `ms`,
   * as intervals between consecutive ticks.
   */
  timing: {
    intervals(ms: number): Promise<number[]>;
    /**
     * CS03: the same host ticks over the next `ms` as wall-clock times (performance.timeOrigin +
     * rAF time, ms since the epoch), so a long interval can be lined up with events in another
     * window (the editor's long tasks) or process.
     */
    ticks(ms: number): Promise<number[]>;
    /**
     * RF04: the host's render divisor (TimeSkipper; 1 = every display tick). 2 on a 120 Hz
     * display = the output renders at 60 /s, as on the user's 60 Hz output display.
     */
    setDivisor(n: number): void;
    /**
     * CS06: start a frame trace of the output process (per host tick: callback time,
     * getCurrentTexture / submit time, GPU done; main-thread stalls, long animation frames, port
     * messages). `traceStop` ends it and returns it; scripts/frame-trace.mjs explains the drops.
     */
    traceStart(): void;
    traceStop(): Promise<import('./frame-trace').FrameTrace>;
  };
  /** SC01: scene document (editor) / scene mirror (output). */
  scene?: SceneTestHook;
  /**
   * SC08, OUTPUT window: the Scene view tab stream (open / asked size / canvas size, frames sent,
   * dropped, acked, createImageBitmap and post times). The editor's half is
   * `window.__renderRiffSceneTab` (scene-view/scene-tab-client.ts).
   */
  sceneTab?: { stats(): SceneTabOutputStats };
  /** P404, OUTPUT window: the Game view tab stream (the editor's half: `__renderRiffGameTab`). */
  gameTab?: { stats(): GameTabOutputStats };
  /** M2b, OUTPUT window: the material files, their shaders' slots and the pipelines built so far. */
  materials?: { stats(): MaterialsStats | null };
  /** M4S, OUTPUT window: the pipelines of (SDF map file, material GLSL file) and how many were built. */
  sdfPairs?: { stats(): SdfPairsStats | null };
  /** G5P3: the passes of `post/` (output window). */
  postPasses?: { stats(): PostPassesStats | null };
  /** P404, OUTPUT window: the Play state it runs in (mirrored from the editor). */
  play?: { playing(): boolean };
  /**
   * SA03, OUTPUT window: the script runner's instances and the built-in `testProbe` component's
   * per-instance hook counts (`<entity>/<component>`; registered with the test hooks only).
   */
  scripts?: {
    status(): ScriptRunnerStatus;
    probe(): Record<string, ProbeRecord>;
    /** SB02: the scripts' override patch now (a copy). */
    patch(): OverridePatch;
    /** SB02: the project scripts' load state (null without the loader). */
    state(): ScriptsStateEvent | null;
  };
}

/** What the EDITOR window installs as `window.__renderRiffTest` (T411). */
export type EditorTestHook = Pick<RenderRiffTestHook, 'underlines' | 'functions' | 'scene'> & {
  adopt(text: string): void;
};

declare global {
  interface Window {
    __renderRiffTest?: RenderRiffTestHook;
  }
}

export const TEST_HOOKS_ENABLED =
  import.meta.env.VITE_RENDER_RIFF_TEST_HOOKS === '1' ||
  import.meta.env.VITE_RENDER_RIFF_SELFTEST === '1';
export const SELFTEST_ENABLED = import.meta.env.VITE_RENDER_RIFF_SELFTEST === '1';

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

/**
 * EDITOR window: the editable-function registry, the editor DOM and `adopt`. Installed under the
 * same global name as the output hook so the e2e specs only choose the page.
 */
export function installEditorTestHooks(deps: {
  /** Show the stage-1 text in the editor (when that function is shown). */
  adopt: (text: string) => void;
  functions: FunctionsHook;
  scene?: SceneTestHook;
}): () => void {
  const hook: EditorTestHook = {
    adopt: deps.adopt,
    underlines: () => readUnderlines(),
    functions: deps.functions,
    ...(deps.scene ? { scene: deps.scene } : {}),
  };
  window.__renderRiffTest = hook as unknown as RenderRiffTestHook;
  return () => {
    if ((window.__renderRiffTest as unknown) === hook) delete window.__renderRiffTest;
  };
}
