/**
 * M2b (plan f4-materials.md D1-D3): the material files of the output window. Every material the
 * scene uses (material-drawn.ts) is read from `materials/<id>.material.json`; the GLSL files they
 * name are file-backed slots (file-slots.ts; function id and fragment id `material.<name>`, template
 * `fragmentMaterial`), one pipeline per GLSL file however many materials share it. The mesh pass
 * reads the result through `materialSource`.
 *
 * What a mesh is drawn with never gets worse than what it was: a file that is missing, does not
 * parse or names a GLSL file that does not compile keeps the material's last good version, else
 * the built-in look. A missing `default` is silent (the built-in look is the default). A mesh that
 * gets a material still being read or compiled keeps the look it had (material-waiting.ts).
 *
 * Problems of a material file (its text, or values its shader does not take) are the diagnostics
 * of id `materials/<id>.material.json`; those of a GLSL file, of its function id. The editor may not
 * hold the text that was compiled (the file was never opened there), so those carry `position`.
 *
 * Outside edits arrive from the watch of the whole folder (`watchMaterials`, G5P3a): a missing file
 * that is created is picked up at once; a deleted one keeps its last good version, with one
 * diagnostic while the scene uses it, until it comes back. `default` is silent only while the meshes
 * have the built-in look: a deleted one whose version is still drawn is reported like the others.
 * The app's own saves are not outside edits: the Code tab applies the text it saved (App.tsx), the
 * API tells what it wrote (`savedMaterialFile`, material-state.ts).
 * The values also have live params (`material.<id>.<param>`, material-live.ts), and a material may have
 * images of `textures/` (M4T: material-images.ts, texture-store.ts).
 * Plain data + functions.
 */
import {
  DEFAULT_MATERIAL_ID,
  isMaterialShaderFile,
  materialFileName,
  materialIdOfFile,
  MATERIALS_DIR,
  materialTextureUses,
  MAX_MATERIAL_FILES,
  parseMaterialFile,
  resolveMaterialValues,
  soundDeclaration,
  type DroppedMeshParam,
  type MaterialDeclaration,
  type MaterialFile,
  type MaterialLookup,
} from '@render-riff/scene';
import type { ParamValue } from '@render-riff/params';
import type { SketchApi } from '../../../shared/preload-api';
import type { TextureFilesApi } from '../../../shared/texture-files';
import type { EditorDiagnostic } from '../editor/diagnostics';
import { lineColAt } from '../../../shared/line-col';
import { materialFunctionId, materialShaderFileOf } from '../functions/function-table';
import type { ApplyOutcome } from '../live/apply-controller';
import {
  BUILTIN_MATERIAL,
  UNKNOWN_MATERIAL,
  type MeshMaterial,
  type MeshMaterialSource,
} from '../stage3/scene/mesh-material-source';
import { buildMaterialPipeline } from '../stage3/scene/mesh-pass';
import {
  backoff,
  applyFileSlot,
  changedFileSlot,
  createFileSlots,
  disposeFileSlots,
  pendingFileSlots,
  pipelineFileSlot,
  retryMissingFileSlot,
  statsFileSlots,
  swapFileSlots,
  syncFileSlots,
  type FileSlotFamily,
  type FileSlots,
  type FileSlotsDeps,
  type FileSlotsStats,
} from './file-slots';
import { movedFileSlot } from './file-slot-rename';
import {
  addLeavingShaders,
  compiledOnce,
  followWaitingMaterials,
  giveUpUnasked,
  isWaitingMaterial,
  noteLeavingMaterials,
} from './material-waiting';
import {
  firstMaterialsRead,
  readsFirstMaterials,
  releaseHeldCompiles,
} from './material-first-read';
import {
  createLiveMaterial,
  drawnMaterial,
  dropMaterialParams,
  followMaterialFile,
  resumeFirstMaterials,
  type LiveMaterial,
} from './material-live';
import {
  createEntryImages,
  followVariants,
  noteTextured,
  givesBuiltin,
  imageProblems,
  pendingImages,
  refreshMaterialImages,
  withImages,
  type EntryImages,
} from './material-images';
import { materialRequestId } from './material-variant';
import { reportMisnamed } from './misnamed-files';
import type { PostParams } from './post-params';
import { shaderErrors } from './material-shader-errors';
import type { MaterialInfo, MaterialsReport } from './protocol/material-report';
import {
  createTextureStore,
  disposeTextures,
  frameTextures,
  statsTextures,
  type TextureStore,
  type TextureStoreDeps,
} from './texture-store';

/** `MAX_MATERIAL_FILES` named ones + `default` (the scene's cap does not count it). */
export const MAX_MATERIAL_SLOTS = MAX_MATERIAL_FILES + 1;
/** A material that failed or is missing is read again at most this often (ms). */
const REREAD_MS = 1000;
/** Unused materials are kept (with their last good version) up to this many. */
const KEEP_ENTRIES = 64;

const MATERIAL_SHADERS: FileSlotFamily = {
  tag: 'material',
  label: 'material',
  folder: MATERIALS_DIR,
  limit: MAX_MATERIAL_SLOTS,
  isFile: isMaterialShaderFile,
  idOf: materialFunctionId,
  fileOf: materialShaderFileOf,
  // the locations of the compile result carry the same id
  fragmentIdOf: materialFunctionId,
  displayPath: (file) => `${MATERIALS_DIR}/${file}`,
  overLimitMessage: (file) =>
    `too many material shaders: ${file} is not loaded (limit ${MAX_MATERIAL_SLOTS} distinct files)`,
  build: buildMaterialPipeline,
  fallback: null,
  fileFirst: true,
  reuseSlots: true,
};

export type MaterialEntry = {
  readonly id: string;
  readonly fileName: string;
  /** `ok` / `failed` = the last text parsed or not; `missing` = no such file. */
  state: 'idle' | 'loading' | 'ok' | 'missing' | 'failed';
  /** The newest file that parsed. */
  file: MaterialFile | null;
  /** The version the meshes are drawn with (behind `file` while its shader never compiled). */
  live: MaterialFile | null;
  /** That version as its file says. The meshes are drawn with `drawnMaterial` (material-live.ts). */
  now: MeshMaterial;
  /** Its live params `material.<id>.<param>`: they stay as long as the entry. */
  readonly liveSet: LiveMaterial;
  /** M4T: its images; `now.textures` is their set. */
  readonly images: EntryImages;
  /** The version `now` was made from. */
  nowOf: MaterialFile | null;
  problem: string | null;
  /** The values of `now`'s version its shader does not take, and what is wrong with its params. */
  ignored: string[];
  /** The problems last sent (joined), '' = none. */
  shown: string;
  /** Bumped by every read / outside change: an older read in flight stops. */
  job: number;
  readAt: number;
  /** The read failed (the file may be fine): it is read again then, as a GLSL file is; null = not so. */
  retryAt: number | null;
  /** Failed reads in a row. */
  failures: number;
};

/** The declaration of each compiled revision of a shader until it goes live. */
type ShaderParams = {
  live: number | null;
  declaration: MaterialDeclaration | null;
  /** What is wrong with it (`soundDeclaration`). */
  problems: readonly string[];
  readonly compiled: Map<number, ReturnType<typeof soundDeclaration>>;
  /** The text of the latest compile (its diagnostics' positions). */
  text: string;
  /** M4T: that compile was of the textured variant (null: none yet). */
  variant: boolean | null;
  /** What its diagnostics say now. */
  shown: readonly EditorDiagnostic[];
};

export type Materials = {
  readonly d: MaterialsDeps;
  readonly slots: FileSlots;
  readonly entries: Map<string, MaterialEntry>;
  readonly params: Map<string, ShaderParams>;
  /** M4T: the images (null: this window has no access to the files), its `revision` last followed. */
  readonly textures: TextureStore | null;
  texturesSeen: number;
  /** The GLSL files that a material in use gives a built-in texture. */
  readonly textured: Set<string>;
  /** M4F2: first compiles that wait for the materials to be read (material-first-read.ts). */
  readonly held: (() => void)[];
  /** The material ids of the last `sync` that are within the cap. */
  referenced: ReadonlySet<string>;
  overLimit: ReadonlySet<string>;
  /** No longer named, but maybe still drawn: a material in use is on its way (material-waiting.ts). */
  readonly leaving: Set<string>;
  /** The materials in use that were on their way at the last frame. */
  readonly waited: Set<string>;
  /** Asked for by a mesh, but in no `sync` yet; true = the scene has had its turn: not waited for. */
  readonly unasked: Map<string, boolean>;
  /** What was last told to `onChange` (a key of it). */
  told: string;
  /** The `*.material.json` ids in `materials/`. */
  readonly folder: Set<string>;
  /** Bumped when `folder` follows a single file: a listing started before that is stale. */
  folderChanges: number;
  /** Shader files deleted while in use; true = the diagnostic is out. */
  readonly gone: Map<string, boolean>;
  /** Settles when the folder is watched: a file read after that is never stale. */
  watching: Promise<void>;
  /** Something `refresh` looks at changed. */
  dirty: boolean;
  /** Moves with everything the meshes are drawn with, the live values included. */
  revision: number;
  /** Moves with the files' values and declarations only: what the editor is told. */
  fileRevision: number;
  /** The ids of the first sync (null: none yet): they take the previous page's live values. */
  resumed: ReadonlySet<string> | null;
  /** Live values of the previous page whose params are not declared yet. */
  readonly saved: Map<string, ParamValue>;
  /** M4R: renamed materials whose entries go once nothing is drawn with them. */
  readonly renamed: Set<string>;
  /** Bumped with `revision` when a declaration changed. */
  declarations: number;
  readonly source: MeshMaterialSource & Pick<MaterialLookup, 'declarations'>;
};

export type MaterialsDeps = FileSlotsDeps & {
  /** Where the live params are registered (absent: the materials have none). */
  params?: PostParams;
  /** These live params do not exist any more. */
  onParamsGone?: (ids: readonly string[]) => void;
  /** M4T: the images of `textures/` (absent: no material has any), and their decoder (tests). */
  textures?: TextureFilesApi | undefined;
  images?: Pick<TextureStoreDeps, 'decode' | 'upload'>;
  /** What the editor is told (`material.files`), when any of it changed. */
  onChange?: (now: MaterialsReport) => void;
  /** M4S: the compiles of a GLSL file together with the SDF map files (sdf-material-pairs.ts). */
  pairs?: {
    readonly errors: (shader: string) => readonly EditorDiagnostic[];
    readonly pending: (shader: string) => boolean;
  };
};

export function createMaterials(d: MaterialsDeps): Materials {
  const params = new Map<string, ShaderParams>();
  const textured = new Set<string>();
  const slots = createFileSlots(MATERIAL_SHADERS, {
    ...d,
    compile: async (req) => {
      const file = materialShaderFileOf(req.fragmentId);
      if (!file) return d.compile(req);
      paramsOf(params, file).text = req.code;
      if (paramsOf(params, file).variant === null) {
        if (readsFirstMaterials(self)) await firstMaterialsRead(self);
        noteTextured(self); // (one may have arrived since the last frame)
      }
      const fragmentId = materialRequestId(file, req.code, textured.has(file));
      const p = paramsOf(params, file);
      p.variant = fragmentId !== req.fragmentId;
      const res = await d.compile({ ...req, fragmentId });
      const declaration = res.result?.material;
      if (declaration)
        paramsOf(params, file).compiled.set(req.revision, soundDeclaration(declaration));
      return res;
    },
    onDiagnostics: (id, list) => {
      const file = materialShaderFileOf(id);
      const shown = withPositions(list, (file && params.get(file)?.text) ?? '');
      if (file) {
        const p = paramsOf(params, file);
        // a compile that failed changes nothing else the editor is told of
        if (p.shown.length > 0 || shown.length > 0) self.dirty = true;
        p.shown = shown;
      }
      d.onDiagnostics(id, shown);
    },
    onReleased: (id) => {
      const file = materialShaderFileOf(id);
      if (file) params.delete(file);
      self.dirty = true;
      d.onDiagnostics(id, []);
      d.onReleased?.(id);
    },
  });
  const self: Materials = {
    d,
    slots,
    entries: new Map(),
    params,
    textures: d.textures
      ? createTextureStore({
          ...{ api: d.textures, device: d.device, onDiagnostics: d.onDiagnostics },
          ...(d.now ? { now: d.now } : {}),
          ...d.images,
        })
      : null,
    texturesSeen: 0,
    textured,
    held: [],
    referenced: new Set(),
    overLimit: new Set(),
    leaving: new Set(),
    waited: new Set(),
    unasked: new Map(),
    told: '',
    folder: new Set(),
    folderChanges: 0,
    gone: new Map(),
    watching: Promise.resolve(),
    dirty: false,
    revision: 0,
    fileRevision: 0,
    resumed: null,
    saved: new Map(),
    renamed: new Set(),
    declarations: 0,
    source: {
      revision: () => self.revision,
      declarations: () => self.declarations,
      of: (id) => {
        const e = self.entries.get(id);
        return e ? drawnMaterial(e) : UNKNOWN_MATERIAL;
      },
      waiting: (id) => isWaitingMaterial(self, id),
      pipeline: (shader, device) => pipelineFileSlot(slots, shader, device),
      imaged: (id) => givesBuiltin(self.entries.get(id)?.live ?? null),
    },
  };
  return self;
}

function paramsOf(params: Map<string, ShaderParams>, file: string): ShaderParams {
  let p = params.get(file);
  if (!p)
    params.set(
      file,
      (p = {
        live: null,
        declaration: null,
        problems: [],
        compiled: new Map(),
        text: '',
        variant: null,
        shown: [],
      }),
    );
  return p;
}

/** `list` with the line and column of each range in the compiled `text`. */
const withPositions = (
  list: readonly EditorDiagnostic[],
  text: string,
): readonly EditorDiagnostic[] =>
  list.map((x) => (x.range ? { ...x, position: lineColAt(text, x.range.from) } : x));

const nowMs = (self: Materials) => (self.d.now ?? Date.now)();

/** The scene uses the materials `ids`: read the new ones (and failed ones it starts to use anew). */
export function syncMaterials(self: Materials, ids: Iterable<string>): void {
  const referenced = new Set<string>();
  const over = new Set<string>();
  let named = 0;
  for (const id of ids) {
    if (id === DEFAULT_MATERIAL_ID) referenced.add(id);
    else if (named < MAX_MATERIAL_FILES) {
      referenced.add(id);
      named++;
    } else over.add(id);
  }
  const before = self.referenced;
  self.referenced = referenced;
  self.unasked.clear();
  resumeFirstMaterials(self, referenced);
  noteOverLimit(self, over);
  const read: MaterialEntry[] = [];
  for (const id of referenced) {
    const e = entryOf(self, id);
    const again =
      !before.has(id) &&
      (e.state === 'missing' || e.state === 'failed') &&
      nowMs(self) - e.readAt >= REREAD_MS;
    if (e.state === 'idle' || again) {
      e.state = 'loading';
      e.readAt = nowMs(self);
      read.push(e);
    }
  }
  noteLeavingMaterials(self, before);
  if (self.entries.size > KEEP_ENTRIES)
    for (const e of [...self.entries.values()])
      if (!referenced.has(e.id) && !self.leaving.has(e.id)) dropEntry(self, e);
  self.dirty = true;
  if (read.length > 0) void readMaterials(self, read);
}

function dropEntry(self: Materials, e: MaterialEntry): void {
  showProblems(self, e, []);
  dropMaterialParams(self, e);
  self.entries.delete(e.id);
  self.renamed.delete(e.id);
}

/** M4R: a material created later under a name that was renamed away has no live values of that one. */
function dropRenamedMaterials(self: Materials): void {
  for (const id of [...self.renamed]) {
    const e = self.entries.get(id);
    if (!e) self.renamed.delete(id);
    else if (!self.referenced.has(id) && !self.leaving.has(id)) dropEntry(self, e);
  }
}

/** Materials over the cap (both layers together): not read, reported once each. */
function noteOverLimit(self: Materials, over: ReadonlySet<string>): void {
  for (const id of self.overLimit)
    if (!over.has(id)) self.d.onDiagnostics(filePath(materialFileName(id)), []);
  for (const id of over) {
    if (self.overLimit.has(id)) continue;
    const file = materialFileName(id);
    const message = `too many material files: ${file} is not loaded (limit ${MAX_MATERIAL_FILES} distinct files, not counting ${DEFAULT_MATERIAL_ID})`;
    self.d.onDiagnostics(filePath(file), [hostDiagnostic(file, message)]);
  }
  self.overLimit = over;
}

const filePath = (file: string) => `${MATERIALS_DIR}/${file}`;
const hostDiagnostic = (file: string, message: string): EditorDiagnostic => ({
  path: filePath(file),
  stage: 'Host',
  message,
  range: null,
});

function entryOf(self: Materials, id: string): MaterialEntry {
  let e = self.entries.get(id);
  if (!e) {
    e = {
      id,
      fileName: materialFileName(id),
      state: 'idle',
      file: null,
      live: null,
      now: UNKNOWN_MATERIAL,
      liveSet: createLiveMaterial(),
      images: createEntryImages(),
      nowOf: null,
      problem: null,
      ignored: [],
      shown: '',
      job: 0,
      readAt: -Infinity,
      retryAt: null,
      failures: 0,
    };
    self.entries.set(id, e);
  }
  return e;
}

/** The files in `materials/` (null: the listing failed, so nothing is known to be missing). */
async function listed(sketch: SketchApi): Promise<ReadonlySet<string> | null> {
  try {
    return new Set(await sketch.list(MATERIALS_DIR));
  } catch {
    return null;
  }
}

/** `files` = everything in `materials/` now. */
function noteFolder(self: Materials, files: Iterable<string>): void {
  self.folder.clear();
  for (const file of files) {
    const id = materialIdOfFile(file);
    if (id !== null) self.folder.add(id);
  }
  self.dirty = true;
}

/** `materials/<file>` exists now, or no longer: the project's list of materials follows. */
export function noteMaterialFile(self: Materials, file: string, exists: boolean): void {
  const id = materialIdOfFile(file);
  if (id === null) return;
  if (exists) self.folder.add(id);
  else self.folder.delete(id);
  self.folderChanges++;
  self.dirty = true;
}

async function readMaterials(self: Materials, read: readonly MaterialEntry[]): Promise<void> {
  const { sketch } = self.d;
  const jobs = read.map((e) => {
    e.retryAt = null;
    return ++e.job;
  });
  await self.watching;
  const changes = self.folderChanges;
  const files = sketch ? await listed(sketch) : new Set<string>();
  if (files && self.folderChanges === changes) noteFolder(self, files);
  await Promise.all(
    read.map(async (e, i) => {
      const mine = () => e.job === jobs[i];
      const fail = (state: 'missing' | 'failed', problem: string | null) => {
        if (!mine()) return;
        e.state = state;
        e.problem = problem;
        self.dirty = true;
      };
      if (!sketch || (files && !files.has(e.fileName)))
        return fail('missing', sketch ? missingProblem(e) : null);
      try {
        const text = await sketch.load(MATERIALS_DIR, e.fileName);
        if (mine()) takeText(self, e, text);
      } catch (err) {
        if (mine()) e.retryAt = nowMs(self) + backoff(e.failures++);
        fail('failed', `cannot load: ${err instanceof Error ? err.message : String(err)}`);
      }
    }),
  );
}

/** Read the used files again whose read failed, after a backoff. What is shown stays until then. */
function retryReads(self: Materials): void {
  let due: MaterialEntry[] | null = null;
  for (const id of self.referenced) {
    const e = self.entries.get(id);
    if (e && e.retryAt !== null && nowMs(self) >= e.retryAt) (due ??= []).push(e);
  }
  if (!due) return;
  for (const e of due) e.readAt = nowMs(self);
  void readMaterials(self, due);
}

/** The text of a material file (read, or changed outside). */
function takeText(self: Materials, e: MaterialEntry, text: string): void {
  const r = parseMaterialFile(e.fileName, text);
  e.retryAt = null;
  e.failures = 0;
  self.dirty = true;
  if (!r.ok) {
    e.state = 'failed';
    // the diagnostic shows the path beside the message
    const prefix = `${filePath(e.fileName)}: `;
    e.problem = r.error.startsWith(prefix) ? r.error.slice(prefix.length) : r.error;
    return;
  }
  e.state = 'ok';
  e.problem = null;
  e.file = r.file;
  if (r.file.shader !== undefined) retryMissingFileSlot(self.slots, r.file.shader);
}

/** `materials/<file>` changed outside the app. False = nothing here uses it. */
export function changedMaterialFile(self: Materials, file: string, text: string): boolean {
  const id = materialIdOfFile(file);
  if (id === null) return changedFileSlot(self.slots, file, text);
  const e = self.entries.get(id);
  if (!e) return false;
  e.job++;
  takeText(self, e, text);
  return true;
}

/** What is said about a material without a file (null: nothing). */
function missingProblem(e: MaterialEntry): string | null {
  if (e.file) return 'the file is gone: its last version is used until it comes back';
  return e.id === DEFAULT_MATERIAL_ID ? null : 'no such file: the built-in look is used';
}

/** `materials/<file>` was created (or came back). False = nothing here uses it. */
export function addedMaterialFile(self: Materials, file: string, text: string): boolean {
  self.gone.delete(file);
  return changedMaterialFile(self, file, text);
}

/** `materials/<file>` was deleted: what is drawn stays. False = nothing here uses it. */
export function removedMaterialFile(self: Materials, file: string): boolean {
  const id = materialIdOfFile(file);
  if (id === null) {
    if (!self.slots.slots.has(file)) return false;
    self.gone.set(file, false);
    return true;
  }
  const e = self.entries.get(id);
  if (!e) return false;
  e.job++;
  e.state = 'missing';
  e.problem = self.referenced.has(id) ? missingProblem(e) : null;
  e.readAt = -Infinity; // looked for again when the scene uses it anew
  self.dirty = true;
  return true;
}

/**
 * The diagnostics of deleted shader files: put out once no load or apply of the file is in flight
 * (its result would replace them), taken back when no material in use names the file any more.
 */
function reportGoneShaders(self: Materials): void {
  for (const [file, shown] of self.gone) {
    const s = self.slots.slots.get(file);
    if (s && self.slots.referenced.has(file)) {
      if (shown || s.state === 'loading') continue;
      self.gone.set(file, true);
      if (self.slots.loadErrors.has(file)) continue; // said so already: it never was read
      const message = 'the file is gone: its last version is used until it comes back';
      self.slots.loadErrors.set(file, message);
      self.dirty = true; // the editor is told
      self.d.onDiagnostics(s.id, [hostDiagnostic(file, message)]);
      continue;
    }
    self.gone.delete(file);
    if (!s) continue;
    s.state = 'missing'; // looked for again when a material names it anew
    if (!shown) continue;
    self.slots.loadErrors.delete(file);
    self.d.onDiagnostics(s.id, []);
  }
}

/** Follow `materials/` on disk. Returns the end of it. */
export function watchMaterials(self: Materials): () => void {
  const { sketch } = self.d;
  if (!sketch) return () => {};
  let end = () => {};
  self.watching = new Promise((ready) => {
    end = sketch.watchFolder(MATERIALS_DIR, {
      onFiles: (files) => {
        noteFolder(
          self,
          files.map((f) => f.file),
        );
        ready(); // the files are read when the scene names them
      },
      onChange: (c) => {
        if (movedFileSlot(self.slots, c)) return;
        if (c.kind !== 'changed') noteMaterialFile(self, c.file, c.kind === 'added');
        if (c.kind === 'removed') removedMaterialFile(self, c.file);
        else if (c.kind === 'added') addedMaterialFile(self, c.file, c.text);
        else changedMaterialFile(self, c.file, c.text);
      },
      onMisnamed: reportMisnamed(MATERIALS_DIR, self.d.onDiagnostics),
      onError: (message) => {
        console.warn(`[material] ${MATERIALS_DIR}/ is not watched: ${message}`);
        ready();
      },
    });
  });
  return () => end();
}

/** Compile + apply `text` to function `material.<name>`; undefined = not a material's id. */
export const applyMaterial = (
  self: Materials,
  id: string,
  text: string,
): Promise<ApplyOutcome> | undefined => {
  const file = materialShaderFileOf(id);
  if (file) {
    // the text is the user's now
    self.gone.delete(file);
    self.slots.loadErrors.delete(file);
  }
  return applyFileSlot(self.slots, id, text);
};

/** Frame boundary: pipelines swap in, and what the meshes are drawn with is brought up to date. */
export function frameMaterials(self: Materials): void {
  giveUpUnasked(self);
  releaseHeldCompiles(self);
  if (self.renamed.size > 0) dropRenamedMaterials(self);
  retryReads(self);
  reportGoneShaders(self);
  swapFileSlots(self.slots);
  for (const s of self.slots.slots.values()) {
    const rev = s.fragment.revision();
    if (rev === null) continue;
    const p = paramsOf(self.params, s.file);
    if (p.live === rev) continue;
    p.live = rev;
    const sound = p.compiled.get(rev);
    p.declaration = sound?.declaration ?? null;
    p.problems = sound?.problems ?? [];
    for (const r of p.compiled.keys()) if (r <= rev) p.compiled.delete(r);
    self.dirty = true;
  }
  if (self.textures) {
    frameTextures(self.textures);
    if (self.textures.revision !== self.texturesSeen) self.dirty = true;
  }
  if (!self.dirty) {
    if (self.waited.size > 0) followWaitingMaterials(self);
    return;
  }
  self.dirty = false;
  refresh(self);
  syncFileSlots(self.slots, shadersInUse(self));
  followVariants(self);
  followWaitingMaterials(self);
  tellChange(self);
}

/** `onChange`, when what it tells is not what it told last. */
function tellChange(self: Materials): void {
  const files = [...namedShaders(self)].sort();
  const project = [...self.folder].sort();
  const used = [...self.referenced].map((id) => entryOf(self, id));
  // `fileRevision` stands for every value and declaration; a live value is not told
  const materials = used.map((e) => infoOf(self, e));
  const key = [
    files.join(),
    project.join(),
    self.fileRevision,
    ...used.map((e) => `${e.id} ${e.state} ${e.problem ?? ''}`),
    ...materials.map((m) => [m.shaderProblems, m.imageProblems].join()),
  ].join('\n');
  if (key === self.told) return;
  self.told = key;
  self.d.onChange?.({ files, project, materials });
}

function infoOf(self: Materials, e: MaterialEntry): MaterialInfo {
  const { shader, values, declaration } = e.now;
  const { user, ...builtin } = values ?? {};
  const file = e.file?.shader;
  const shaderProblems =
    file === undefined
      ? []
      : [...shaderErrors(self, file), ...(self.params.get(file)?.problems ?? [])];
  const images = imageProblems(self, e, true);
  return {
    id: e.id,
    state: e.state === 'idle' ? 'loading' : e.state,
    problem: e.problem,
    shader,
    values: { ...builtin, ...(user ? Object.fromEntries(user) : {}) },
    ...(declaration === undefined ? {} : { declaration }),
    ...(shaderProblems.length > 0 ? { shaderProblems } : {}),
    ...(images.length > 0 ? { imageProblems: images } : {}),
  };
}

/** The GLSL files the files of the materials in use name. */
function namedShaders(self: Materials): Set<string> {
  const named = new Set<string>();
  for (const id of self.referenced) {
    const shader = self.entries.get(id)?.file?.shader;
    if (shader !== undefined) named.add(shader);
  }
  return named;
}

/**
 * Every GLSL file the materials in use need: those their files name and, while there are slots for
 * them, those still drawn: by a material whose new shader has not compiled yet, or by a mesh whose
 * new material is on its way.
 */
function shadersInUse(self: Materials): Set<string> {
  const named = namedShaders(self);
  const all = new Set(named);
  for (const id of self.referenced) {
    const shader = self.entries.get(id)?.live?.shader;
    if (shader !== undefined) all.add(shader);
  }
  const inUse = all.size > MAX_MATERIAL_SLOTS ? named : all;
  addLeavingShaders(self, inUse, MAX_MATERIAL_SLOTS);
  return inUse;
}

/** Bring every material's `now` up to date; `revision` moves only when one changed. */
function refresh(self: Materials): void {
  for (const e of self.entries.values()) {
    // a new version whose shader never compiled waits while the drawn one still works
    if (e.file && (!e.live || compiledOnce(self, e.file) || !compiledOnce(self, e.live)))
      e.live = e.file;
    if (updateNow(self, e)) {
      self.revision++;
      self.fileRevision++;
      followMaterialFile(self, e);
    }
  }
  refreshMaterialImages(self);
  for (const e of self.entries.values())
    showProblems(self, e, [
      ...(e.problem !== null ? [e.problem] : e.ignored),
      ...imageProblems(self, e),
    ]);
}

/** True = changed. */
function updateNow(self: Materials, e: MaterialEntry): boolean {
  if (!e.live) {
    const next =
      e.id === DEFAULT_MATERIAL_ID && e.state === 'missing' ? BUILTIN_MATERIAL : UNKNOWN_MATERIAL;
    if (e.now === next) return false;
    if (e.now.declaration !== next.declaration) self.declarations++;
    e.now = next;
    return true;
  }
  const { shader } = e.live;
  const declaration =
    shader === undefined ? undefined : (self.params.get(shader)?.declaration ?? null);
  if (e.nowOf === e.live && e.now.declaration === declaration) return false;
  const dropped: DroppedMeshParam[] = [];
  const values = resolveMaterialValues(e.live.values ?? {}, declaration, dropped);
  if (e.now.declaration !== declaration) self.declarations++;
  const undeclared: string[] = [];
  materialTextureUses(e.live.textures, declaration, undeclared);
  e.now = withImages({ shader: shader ?? null, values, declaration }, e.images.set);
  e.nowOf = e.live;
  e.ignored = [
    ...dropped.map((x) => `values.${x.id}: ${x.reason} (this value is ignored)`),
    ...undeclared.map((x) => `${x} (this one is ignored)`),
    ...((shader !== undefined && self.params.get(shader)?.problems) || []),
  ];
  return true;
}

function showProblems(self: Materials, e: MaterialEntry, problems: readonly string[]): void {
  const key = problems.join('\n');
  if (key === e.shown) return;
  e.shown = key;
  self.d.onDiagnostics(
    filePath(e.fileName),
    problems.map((m) => hostDiagnostic(e.fileName, m)),
  );
}

/** RX1: what the materials `ids` (the scene's references now) still wait for. */
export function pendingMaterials(self: Materials, ids: Iterable<string>): string[] {
  const out: string[] = [];
  const shaders = new Set<string>();
  for (const id of new Set(ids)) {
    if (self.overLimit.has(id)) continue;
    const e = self.entries.get(id);
    if (!e || e.state === 'idle' || e.state === 'loading') out.push(materialFileName(id));
    if (e?.file?.shader !== undefined) shaders.add(e.file.shader);
    if (e) out.push(...pendingImages(self, e));
  }
  return [...out, ...pendingFileSlots(self.slots, shaders)];
}

/** The function ids of the shaders the materials `ids` are drawn with now (Frame Debugger). */
export function materialFunctionsOf(self: Materials, ids: Iterable<string>): string[] {
  const out = new Set<string>();
  for (const id of ids) {
    const shader = self.entries.get(id)?.now.shader;
    if (shader != null) out.add(materialFunctionId(shader));
  }
  return [...out];
}

export interface MaterialsStats extends FileSlotsStats {
  materials: { id: string; state: MaterialEntry['state']; shader: string | null }[];
  /** Pipelines built since the start (a value-only change adds none). */
  builds: number;
  revision: number;
  /** M4T: the images (absent: this window has none). */
  images?: ReturnType<typeof statsTextures>;
}

export function statsMaterials(self: Materials): MaterialsStats {
  return {
    ...statsFileSlots(self.slots),
    materials: [...self.entries.values()].map((e) => ({
      id: e.id,
      state: e.state,
      shader: e.now.shader,
    })),
    builds: self.slots.builds,
    revision: self.revision,
    ...(self.textures ? { images: statsTextures(self.textures) } : {}),
  };
}

export function disposeMaterials(self: Materials): void {
  for (const e of self.entries.values()) dropMaterialParams(self, e);
  if (self.textures) disposeTextures(self.textures);
  disposeFileSlots(self.slots);
}
