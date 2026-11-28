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
 * Plain data + functions.
 */
import {
  buildSdfPipeline,
  createUserFragment,
  DEFAULT_SDF_MAP_GLSL,
  type UserFragment,
} from '@render-riff/render-graph/standard';
import { isSdfMapFile, SDF_MAP_SKETCH } from '@render-riff/scene';
import {
  SDF_MAP_FRAGMENT_ID,
  type CompileRequest,
  type CompileResponse,
} from '../../../shared/compiler-protocol';
import type { SketchApi } from '../../../shared/preload-api';
import type { EditorDiagnostic } from '../editor/diagnostics';
import { sdfMapFileOf, sdfMapFunctionId } from '../editor/functions/app-functions';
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
  /** The file was loaded + applied by `sync` (or an apply came first). */
  started: boolean;
}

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
}

export type SdfMaps = {
  readonly d: SdfMapsDeps;
  readonly slots: Map<string, SdfMapSlot>;
  /** Auto-loads that failed to read the file (warned once per file). */
  readonly loadErrors: Map<string, string>;
  disposed: boolean;
};

export function createSdfMaps(d: SdfMapsDeps): SdfMaps {
  return { d, slots: new Map(), loadErrors: new Map(), disposed: false };
}

/** The slot of `file` (created on first use; null for a bad file name). */
export function slotSdfMaps(self: SdfMaps, file: string): SdfMapSlot | null {
  if (!isSdfMapFile(file)) return null;
  let s = self.slots.get(file);
  if (s) return s;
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
    displayPath: `sketches/${SDF_MAP_SKETCH}/${file}`,
    fragmentId: SDF_MAP_FRAGMENT_ID,
  });
  s = { file, id, fragment, controller, started: false };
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
  const s = file ? slotSdfMaps(self, file) : null;
  if (!s) return undefined;
  s.started = true;
  return s.controller.apply(text);
}

/** The scene references `files`: create their slots; auto-load the ones nobody applied. */
export function syncSdfMaps(self: SdfMaps, files: Iterable<string>): void {
  for (const file of files) {
    const s = slotSdfMaps(self, file);
    if (!s || s.started) continue;
    s.started = true;
    void autoLoad(self, s);
  }
}

async function autoLoad(self: SdfMaps, s: SdfMapSlot): Promise<void> {
  await self.d.ready().catch(() => {});
  if (self.disposed || self.d.hasSource(s.id) || !self.d.sketch) return;
  let text: string;
  try {
    text = await self.d.sketch.load(SDF_MAP_SKETCH, s.file, DEFAULT_SDF_MAP_GLSL);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!self.loadErrors.has(s.file)) console.warn(`[sdf] cannot load ${s.file}: ${msg}`);
    self.loadErrors.set(s.file, msg);
    s.started = false; // try again on the next scene change
    return;
  }
  // an editor apply may have arrived while the file was read: it wins
  if (self.disposed || self.d.hasSource(s.id)) return;
  const o = await s.controller.apply(text);
  if (o.status === 'applied') self.d.onAutoApplied?.(s.id, text);
}

/** Frame boundary: swap staged pipelines in (every slot). */
export function swapSdfMaps(self: SdfMaps): void {
  for (const s of self.slots.values()) s.fragment.swap();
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
  files: { file: string; id: string; revision: number | null }[];
  loadErrors: Record<string, string>;
}

export function statsSdfMaps(self: SdfMaps): SdfMapsStats {
  return {
    files: [...self.slots.values()].map((s) => ({
      file: s.file,
      id: s.id,
      revision: s.fragment.revision(),
    })),
    loadErrors: Object.fromEntries(self.loadErrors),
  };
}

export function disposeSdfMaps(self: SdfMaps): void {
  self.disposed = true;
  for (const s of self.slots.values()) s.fragment.dispose();
  self.slots.clear();
}
