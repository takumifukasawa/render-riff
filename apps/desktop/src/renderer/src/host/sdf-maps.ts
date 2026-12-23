/**
 * Engine-side SDF map files (T416, decision 0014 Q20: entities reference shader files). One slot
 * per `sketches/sdf/<file>` the scene references: a `UserFragment` (render-graph user-fragment.ts,
 * built by `buildSdfPipeline`: the G-buffer pipeline + its depth-only shadow twin) behind its own
 * apply controller (function id `sdf.<name>`, fragment id `map`, template `fragmentSdf`). So
 * every file has its own revisions, GLSL-line diagnostics and last good pipeline: a failing edit
 * of one file keeps that file's last good pipeline and never touches another file's objects
 * (failure isolation). Until a file compiled once, its objects are not drawn.
 *
 * `sync(files)` (the engine service calls it when the scene mirror changes) creates the slots of
 * new files; once the start restore is done (`ready`), a file nobody applied yet (no saved
 * last-good source, no editor apply) is loaded through the sketch files API (created from the
 * default sphere when missing) and applied, so a scene opened in a fresh session draws its SDF
 * objects without an edit. `swap()` runs at every host frame boundary (a host client).
 * R411 (review 4b A3 / F4): at most MAX_SDF_MAP_FILES slots (the scene validation cap, which keeps
 * the window under main's per-sketch watch cap); a file over it gets one error diagnostic on its
 * `sdf.<name>` id and no slot. An auto-load that could not read the file (diagnostic on the id),
 * or whose apply failed for a reason other than the code (the device was lost / recovering, the
 * compiler host was down), waits and is tried again at a frame boundary after a backoff (once the
 * device is back), not on every scene change. A compile failure or a pipeline error on a live
 * device is the code's: it waits for the user's edit.
 * Plain data + functions.
 */
import {
  buildSdfPipeline,
  createUserFragment,
  DEFAULT_SDF_MAP_GLSL,
  type UserFragment,
} from '@render-riff/render-graph/standard';
import { isSdfMapFile, MAX_SDF_MAP_FILES, SDF_MAP_SKETCH } from '@render-riff/scene';
import {
  SDF_MAP_FRAGMENT_ID,
  type CompileRequest,
  type CompileResponse,
} from '../../../shared/compiler-protocol';
import type { SketchApi } from '../../../shared/preload-api';
import type { EditorDiagnostic } from '../editor/diagnostics';
import { sdfMapFileOf, sdfMapFunctionId } from '../functions/function-table';
import {
  createApplyController,
  type ApplyController,
  type ApplyOutcome,
} from '../live/apply-controller';

export interface SdfMapSlot {
  readonly file: string;
  readonly id: string;
  readonly fragment: UserFragment;
  readonly controller: ApplyController;
  /**
   * `idle`: not loaded yet; `loading`: an auto-load is in flight; `done`: applied, or an apply /
   * a saved source owns it, or its code failed (the user's edit comes next); `wait`: the
   * auto-load failed for a reason that is not the code (retried after `retryAt`, R411).
   */
  state: 'idle' | 'loading' | 'done' | 'wait';
  retryAt: number;
  /** The wait is for the GPU device (a failed apply), not for the file (a failed read). */
  needsDevice: boolean;
  failures: number;
}

/** First retry delay of a waiting auto-load (doubles per failure, up to the max). */
export const SDF_RETRY_MS = 1000;
export const SDF_RETRY_MAX_MS = 30_000;

export interface SdfMapsDeps {
  device: () => GPUDevice | null;
  acquire: () => Promise<GPUDevice>;
  compile: (req: CompileRequest) => Promise<CompileResponse>;
  onDiagnostics: (id: string, list: readonly EditorDiagnostic[]) => void;
  /** Sketch files (output side); absent = files are never auto-loaded. */
  sketch?: SketchApi;
  /** The start restore (auto-loads wait for it, so a saved source wins). */
  ready: () => Promise<void>;
  /** A source for `id` is live or being restored / applied (skip the auto-load). */
  hasSource: (id: string) => boolean;
  /** An auto-load applied `text` (the service records it for last-good). */
  onAutoApplied?: (id: string, text: string) => void;
  /**
   * R413 (R411 residual): wraps an auto-load's apply; the service puts the crash-loop marker (and
   * the text) on disk before `run` and clears it after a run of good frames. Absent = plain run.
   */
  guardAutoApply?: (
    id: string,
    text: string,
    run: () => Promise<ApplyOutcome['status']>,
  ) => Promise<ApplyOutcome['status']>;
  now?: () => number;
}

export type SdfMaps = {
  readonly d: SdfMapsDeps;
  readonly slots: Map<string, SdfMapSlot>;
  /** Auto-loads that failed to read the file (warned once per file). */
  readonly loadErrors: Map<string, string>;
  /** Files the scene references over MAX_SDF_MAP_FILES (no slot; reported once each). */
  readonly overLimit: Set<string>;
  /** The files of the last `sync` (only those are retried). */
  referenced: ReadonlySet<string>;
  disposed: boolean;
};

export function createSdfMaps(d: SdfMapsDeps): SdfMaps {
  return {
    d,
    slots: new Map(),
    loadErrors: new Map(),
    overLimit: new Set(),
    referenced: new Set(),
    disposed: false,
  };
}

const displayPathOf = (file: string) => `sketches/${SDF_MAP_SKETCH}/${file}`;
const hostDiagnostic = (file: string, message: string): EditorDiagnostic[] => [
  { path: displayPathOf(file), stage: 'Host', message, range: null },
];
const overLimitMessage = (file: string) =>
  `too many SDF map files: ${file} is not loaded (limit ${MAX_SDF_MAP_FILES} distinct files)`;

/**
 * The slot of `file` (created on first use). Null for a bad file name, or (with `limited`) for a
 * new file once MAX_SDF_MAP_FILES slots exist.
 */
export function slotSdfMaps(self: SdfMaps, file: string): SdfMapSlot | null {
  if (!isSdfMapFile(file)) return null;
  let s = self.slots.get(file);
  if (s) return s;
  if (self.slots.size >= MAX_SDF_MAP_FILES) return null;
  const id = sdfMapFunctionId(file);
  const fragment = createUserFragment({
    label: `sdf map ${file}`,
    device: self.d.device,
    acquire: self.d.acquire,
    build: buildSdfPipeline,
  });
  const controller = createApplyController({
    compile: self.d.compile,
    applyCompute: (wgsl, rev) => fragment.apply(wgsl, rev),
    supersede: (rev) => fragment.supersede(rev),
    onDiagnostics: (list) => self.d.onDiagnostics(id, list),
    sketchPath: `${SDF_MAP_SKETCH}/${file}`,
    displayPath: displayPathOf(file),
    fragmentId: SDF_MAP_FRAGMENT_ID,
  });
  s = {
    file,
    id,
    fragment,
    controller,
    state: 'idle',
    retryAt: 0,
    needsDevice: false,
    failures: 0,
  };
  self.slots.set(file, s);
  return s;
}

/** Compile + apply `text` to function `id` (`sdf.<name>`); undefined = not an SDF map id. */
export function applySdfMaps(
  self: SdfMaps,
  id: string,
  text: string,
): Promise<ApplyOutcome> | undefined {
  const file = sdfMapFileOf(id);
  if (!file || !isSdfMapFile(file)) return undefined;
  const s = slotSdfMaps(self, file);
  if (!s) throw new Error(overLimitMessage(file));
  s.state = 'done';
  return s.controller.apply(text);
}

/**
 * PB07 (Q131 follow-up, MAX_SDF_MAP_FILES): the slot of `file` is no longer needed (the file was
 * renamed away): its pipeline is disposed and the slot is freed, so a long session of renames
 * never fills the MAX_SDF_MAP_FILES slots with names nothing uses. An auto-load in flight for it
 * stops (the state leaves `loading`). False when there was no slot.
 */
export function releaseSdfMap(self: SdfMaps, file: string): boolean {
  const s = self.slots.get(file);
  if (!s) return false;
  s.state = 'done';
  s.fragment.dispose();
  self.slots.delete(file);
  self.loadErrors.delete(file);
  self.overLimit.delete(file);
  if (self.referenced.has(file)) {
    const next = new Set(self.referenced);
    next.delete(file);
    self.referenced = next;
  }
  return true;
}

/** The scene references `files`: create their slots; auto-load the ones nobody applied. */
export function syncSdfMaps(self: SdfMaps, files: Iterable<string>): void {
  const referenced = new Set<string>();
  for (const file of files) {
    referenced.add(file);
    const s = slotSdfMaps(self, file);
    if (!s) {
      if (isSdfMapFile(file) && !self.overLimit.has(file)) {
        self.overLimit.add(file);
        console.warn(`[sdf] ${overLimitMessage(file)}`);
        self.d.onDiagnostics(sdfMapFunctionId(file), hostDiagnostic(file, overLimitMessage(file)));
      }
      continue;
    }
    if (s.state === 'idle') void autoLoad(self, s);
  }
  self.referenced = referenced;
}

const now = (self: SdfMaps) => (self.d.now ?? Date.now)();

/** The auto-load failed for a reason that is not the code: try again after a backoff. */
function waitSlot(self: SdfMaps, s: SdfMapSlot, needsDevice: boolean): void {
  s.state = 'wait';
  s.needsDevice = needsDevice;
  s.retryAt = now(self) + Math.min(SDF_RETRY_MS * 2 ** s.failures, SDF_RETRY_MAX_MS);
  s.failures++;
}

async function autoLoad(self: SdfMaps, s: SdfMapSlot): Promise<void> {
  s.state = 'loading';
  await self.d.ready().catch(() => {});
  if (s.state !== 'loading') return; // an apply came first
  if (self.disposed || self.d.hasSource(s.id) || !self.d.sketch) {
    s.state = 'done';
    return;
  }
  let text: string;
  try {
    text = await self.d.sketch.load(SDF_MAP_SKETCH, s.file, DEFAULT_SDF_MAP_GLSL);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!self.loadErrors.has(s.file)) {
      console.warn(`[sdf] cannot load ${s.file}: ${msg}`);
      self.d.onDiagnostics(
        s.id,
        hostDiagnostic(s.file, `cannot load ${displayPathOf(s.file)}: ${msg}`),
      );
    }
    self.loadErrors.set(s.file, msg);
    if (s.state === 'loading') waitSlot(self, s, false);
    return;
  }
  self.loadErrors.delete(s.file);
  // an editor apply may have arrived while the file was read: it wins
  if (s.state !== 'loading') return;
  if (self.disposed || self.d.hasSource(s.id)) {
    s.state = 'done';
    return;
  }
  const before = self.d.device();
  const run = async (): Promise<ApplyOutcome['status']> => {
    // an editor apply that arrived while the guard saved: it wins (no older text over it)
    if (s.state !== 'loading' || self.disposed) return 'stale';
    try {
      return (await s.controller.apply(text)).status;
    } catch {
      return 'host-error';
    }
  };
  let status: ApplyOutcome['status'];
  try {
    status = self.d.guardAutoApply ? await self.d.guardAutoApply(s.id, text, run) : await run();
  } catch {
    status = 'host-error';
  }
  if (s.state !== 'loading') return;
  if (status === 'applied') {
    s.state = 'done';
    s.failures = 0;
    self.d.onAutoApplied?.(s.id, text);
    return;
  }
  // the code's own failure (or a newer apply / teardown owns the slot): no retry
  const codeFailed =
    status === 'compile-failed' ||
    (status === 'gpu-failed' && before !== null && self.d.device() === before);
  if (codeFailed || status === 'stale' || status === 'disposed') s.state = 'done';
  else waitSlot(self, s, true); // device lost / recovering, compiler host down (F4)
}

/** Frame boundary: swap staged pipelines in (every slot); start the retries that are due. */
export function swapSdfMaps(self: SdfMaps): void {
  for (const s of self.slots.values()) s.fragment.swap();
  if (self.disposed) return;
  let t: number | null = null;
  for (const s of self.slots.values()) {
    if (s.state !== 'wait' || !self.referenced.has(s.file)) continue;
    if (s.needsDevice && self.d.device() === null) continue; // still recovering
    t ??= now(self);
    if (t >= s.retryAt) void autoLoad(self, s);
  }
}

/**
 * RX1: the files among `files` (the scene's references now) whose first compile has not ended: not
 * looked at yet, or being loaded / applied. A file that failed (its code, its read, a retry
 * waiting) or that has no slot (bad name, over the limit) is not pending.
 */
export function pendingSdfMaps(self: SdfMaps, files: Iterable<string>): string[] {
  const out: string[] = [];
  for (const file of new Set(files)) {
    if (!isSdfMapFile(file) || self.overLimit.has(file)) continue;
    const state = self.slots.get(file)?.state ?? 'idle';
    if (state === 'idle' || state === 'loading') out.push(file);
  }
  return out;
}

/** The last good G-buffer pipeline of `file` on `device` (null = not compiled yet). */
export function pipelineSdfMaps(
  self: SdfMaps,
  file: string,
  device: GPUDevice,
): GPURenderPipeline | null {
  return self.slots.get(file)?.fragment.current(device) ?? null;
}

export interface SdfMapsStats {
  files: { file: string; id: string; revision: number | null; state: SdfMapSlot['state'] }[];
  loadErrors: Record<string, string>;
  /** Referenced files over MAX_SDF_MAP_FILES (not loaded). */
  overLimit: string[];
}

export function statsSdfMaps(self: SdfMaps): SdfMapsStats {
  return {
    files: [...self.slots.values()].map((s) => ({
      file: s.file,
      id: s.id,
      revision: s.fragment.revision(),
      state: s.state,
    })),
    loadErrors: Object.fromEntries(self.loadErrors),
    overLimit: [...self.overLimit],
  };
}

export function disposeSdfMaps(self: SdfMaps): void {
  self.disposed = true;
  for (const s of self.slots.values()) s.fragment.dispose();
  self.slots.clear();
}
