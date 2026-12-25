/**
 * G5P3 (plan post-passes.md, decision 0046): the post passes of the project's `post/` folder. Every
 * `post/<id>.post.json` is one graph pass `post:<id>`; the GLSL files they name are file-backed
 * slots (file-slots.ts; function id and fragment id `post.<name>`, template `fragmentPost`), one
 * pipeline per GLSL file however many passes share it.
 *
 * This module owns what must outlive a graph pass: the slots, the histories of the passes that read
 * `prev`, and one ParamSet per pass (`post.<id>.enabled` / `.mix` / `.<param>`, in the registry of
 * the host post params, so MIDI, timelines, `params.set` and the session values reach them as they
 * reach `bloom.*`). A change of `enabled`, `point`, `priority`, `mix` or a value builds no pipeline
 * and keeps the history.
 *
 * Values: declared default < file < live. A param's declared `default` in its set is the file's
 * value, so an edit of the file resets only the params whose value it changed (`reschemaParamSet`)
 * and a restart goes back to the file.
 *
 * What is drawn never gets worse than what it was: a JSON that does not parse keeps the pass's last
 * good settings, a GLSL that does not compile or is deleted its last good pipeline, a new `shader`
 * that never compiled the previous one. Each says so in one diagnostic, on `post/<id>.post.json` or
 * on the shader's function id. A pass is off in the graph until its first pipeline exists.
 *
 * Everything that arrives from the folder watch takes effect in `framePostPasses`, once per host
 * frame, before the graph runs. Plain data + functions.
 */
import {
  type DeclaredParamSlot,
  isPostShaderFile,
  MAX_POST_FILES,
  parsePostFile,
  POST_DIR,
  postFileName,
  postIdOfFile,
  postParamDecls,
  type PostFile,
  type PostFileDeclaration,
  type PostFilePoint,
} from '@render-riff/features';
import { defineParams, resetParams, type ParamValue } from '@render-riff/params';
import {
  graphErrors,
  resetGraphPass,
  setGraphPassEnabled,
  type RenderGraph,
} from '@render-riff/render-graph';
import {
  addPostHistory,
  addPostPass,
  buildUserFragmentPipeline,
  createPostHistories,
  createUserPostPass,
  disposePostHistories,
  movePostPass,
  postHistoryBytes,
  preparePostHistory,
  POST_USER_PARAMS,
  removePostHistory,
  type PostHistories,
  type PostPlace,
  type UserPostPassOptions,
} from '@render-riff/render-graph/standard';
import { lineColAt } from '../../../shared/line-col';
import type { EditorDiagnostic } from '../editor/diagnostics';
import { postShaderFileOf, postShaderFunctionId } from '../functions/function-table';
import type { ApplyOutcome } from '../live/apply-controller';
import type { ShaderDocState } from './shader-doc-state';
import {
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
import { reportMisnamed } from './misnamed-files';
import {
  dropFileParams,
  moveFileValues,
  movedValues,
  resumeFileParam,
  takeFileParams,
  type FileParams,
} from './file-param-sets';
import type { PostParams } from './post-params';

/** A pass names one GLSL file, so the passes cannot need more. */
export const MAX_POST_SHADERS = MAX_POST_FILES;

const POST_SHADERS: FileSlotFamily = {
  tag: 'post',
  label: 'post',
  folder: POST_DIR,
  limit: MAX_POST_SHADERS,
  isFile: isPostShaderFile,
  idOf: postShaderFunctionId,
  fileOf: postShaderFileOf,
  // the locations of the compile result carry the same id
  fragmentIdOf: postShaderFunctionId,
  displayPath: (file) => `${POST_DIR}/${file}`,
  overLimitMessage: (file) =>
    `too many post shaders: ${file} is not loaded (limit ${MAX_POST_SHADERS} distinct files)`,
  build: (device, module) => buildUserFragmentPipeline(device, module, 'post pass'),
  fallback: null,
  fileFirst: true,
  reuseSlots: true,
};

type PostEntry = FileParams & {
  readonly id: string;
  /** The newest file that parsed. */
  file: PostFile | null;
  /** The version that runs (behind `file` while its shader never compiled). */
  live: PostFile | null;
  /** What `params` and `slots` were made from. */
  madeOf: { live: PostFile; declaration: PostFileDeclaration | null } | null;
  /** Where each param goes among the user floats. */
  slots: readonly DeclaredParamSlot[];
  readonly packed: Float32Array;
  /** The options of the graph pass; `history` is set and taken away here. */
  readonly options: UserPostPassOptions;
  /** The pass in the graph: how to take it out, where it is, whether it is on. */
  pass: { remove: () => void; place: PostPlace; on: boolean } | null;
  /** `saved` has values of its own: it was there at the start (the previous page's), or was renamed. */
  resumes: boolean;
  /** Its file was deleted: `drawn` one frame more unless another file came in (a rename). */
  gone: false | 'new' | 'drawn';
  /** Why the file is not used as it is (its text). */
  problem: string | null;
  /** Values its shader does not take, params that cannot be live. */
  ignored: readonly string[];
  /** Why it cannot run: no history left. */
  blocked: string | null;
  /** The problems last sent (joined), '' = none. */
  shown: string;
};

/** The declaration of each compiled revision of a shader until it goes live (as material-files.ts). */
type ShaderParams = {
  live: number | null;
  declaration: PostFileDeclaration | null;
  readonly compiled: Map<number, PostFileDeclaration>;
  /** The text of the latest compile (its diagnostics' positions). */
  text: string;
  /** What its diagnostics say now. */
  shown: readonly EditorDiagnostic[];
};

export type PostPassesDeps = FileSlotsDeps & {
  params: PostParams;
  /** The host's graph (null before the first device). */
  graph: () => RenderGraph | null;
  /** The GLSL files (names inside `post/`) the passes name changed (sorted). */
  onShaders?: (files: readonly string[]) => void;
  /** These live params do not exist any more. */
  onParamsGone?: (ids: readonly string[]) => void;
};

export type PostPasses = {
  readonly d: PostPassesDeps;
  readonly slots: FileSlots;
  readonly histories: PostHistories;
  readonly entries: Map<string, PostEntry>;
  /** Files over `MAX_POST_FILES`: id -> text, taken in when another one goes. */
  readonly waiting: Map<string, string>;
  readonly shaders: Map<string, ShaderParams>;
  /** Shader files deleted while in use; true = the diagnostic is out. */
  readonly gone: Map<string, boolean>;
  /** Live values of the previous page whose params are not declared yet. */
  readonly saved: Map<string, ParamValue>;
  /** M4R: the live values (not the file's) of passes whose file went, by id: a rename may follow. */
  readonly left: Map<string, ReadonlyMap<string, ParamValue>>;
  /** The new names of renamed passes whose files were not seen yet. */
  readonly renamedTo: Set<string>;
  /** The GLSL files last told to `onShaders` (joined). */
  named: string;
  /** The files of the start are known. */
  listed: boolean;
  /** Something `refresh` looks at changed. */
  dirty: boolean;
  /** A pass came in since the last frame. */
  added: boolean;
};

export function createPostPasses(d: PostPassesDeps): PostPasses {
  const shaders = new Map<string, ShaderParams>();
  const slots = createFileSlots(POST_SHADERS, {
    ...d,
    compile: async (req) => {
      const file = postShaderFileOf(req.fragmentId);
      if (file) shaderOf(shaders, file).text = req.code;
      const res = await d.compile(req);
      const declaration = res.result?.post;
      if (file && declaration) shaderOf(shaders, file).compiled.set(req.revision, declaration);
      // off the frame path, before the shader's own pipeline: no frame has to create them
      if (declaration?.reads.includes('prev')) await prepareHistory(d);
      return res;
    },
    onDiagnostics: (id, list) => {
      const file = postShaderFileOf(id);
      const shown = withPositions(list, (file && shaders.get(file)?.text) ?? '');
      if (file) shaderOf(shaders, file).shown = shown;
      d.onDiagnostics(id, shown);
    },
    onReleased: (id) => {
      const file = postShaderFileOf(id);
      if (file) shaders.delete(file);
      self.dirty = true;
      d.onDiagnostics(id, []);
      d.onReleased?.(id);
    },
  });
  const self: PostPasses = {
    d,
    slots,
    histories: createPostHistories(),
    entries: new Map(),
    waiting: new Map(),
    shaders,
    gone: new Map(),
    saved: new Map(),
    left: new Map(),
    renamedTo: new Set(),
    named: '',
    listed: d.sketch === undefined,
    dirty: false,
    added: false,
  };
  return self;
}

/** Failing is no reason to keep the shader back: the history then creates its pipelines itself. */
async function prepareHistory(d: PostPassesDeps): Promise<void> {
  try {
    await preparePostHistory(d.device() ?? (await d.acquire()));
  } catch (e) {
    console.warn(`[post] history pipelines: ${String(e)}`);
  }
}

function shaderOf(shaders: Map<string, ShaderParams>, file: string): ShaderParams {
  let p = shaders.get(file);
  if (!p)
    shaders.set(
      file,
      (p = { live: null, declaration: null, compiled: new Map(), text: '', shown: [] }),
    );
  return p;
}

/** `list` with the line and column of each range in the compiled `text`. */
const withPositions = (
  list: readonly EditorDiagnostic[],
  text: string,
): readonly EditorDiagnostic[] =>
  list.map((x) => (x.range ? { ...x, position: lineColAt(text, x.range.from) } : x));

const filePath = (file: string) => `${POST_DIR}/${file}`;
const hostDiagnostic = (file: string, message: string): EditorDiagnostic => ({
  path: filePath(file),
  stage: 'Host',
  message,
  range: null,
});

// ---- the files ----

/** Follow `post/` on disk. Returns the end of it. */
export function watchPostPasses(self: PostPasses): () => void {
  const { sketch } = self.d;
  if (!sketch) return () => {};
  return sketch.watchFolder(POST_DIR, {
    onFiles: (files) => {
      for (const f of files)
        if (postIdOfFile(f.file) !== null) takeFile(self, f.file, f.text, true);
      self.listed = true;
    },
    onChange: (c) => {
      if (movedFileSlot(self.slots, c)) return;
      if (c.kind === 'removed') removedPostFile(self, c.file);
      else changedPostFile(self, c.file, c.text);
    },
    onMisnamed: reportMisnamed(POST_DIR, self.d.onDiagnostics),
    onError: (message) => {
      console.warn(`[post] ${POST_DIR}/ is not watched: ${message}`);
      void readOnce(self);
    },
  });
}

/** The folder cannot be watched: its passes run as they are now. */
async function readOnce(self: PostPasses): Promise<void> {
  const sketch = self.d.sketch!;
  const files = await sketch.list(POST_DIR).catch(() => []);
  for (const file of files) {
    if (postIdOfFile(file) === null) continue;
    try {
      takeFile(self, file, await sketch.load(POST_DIR, file), true);
    } catch (e) {
      console.warn(`[post] cannot load ${filePath(file)}: ${String(e)}`);
    }
  }
  self.listed = true;
}

/** `post/<file>` was created or changed (outside the app, or by the API after its own save). */
export function changedPostFile(self: PostPasses, file: string, text: string): void {
  if (postIdOfFile(file) !== null) takeFile(self, file, text, false);
  else {
    self.gone.delete(file); // it exists (again)
    changedFileSlot(self.slots, file, text);
  }
}

/** `post/<file>` was deleted: its pass goes at the next frame; a shader's picture stays. */
export function removedPostFile(self: PostPasses, file: string): void {
  const id = postIdOfFile(file);
  if (id === null) {
    if (self.slots.slots.has(file)) self.gone.set(file, false);
    return;
  }
  if (self.waiting.delete(id)) self.d.onDiagnostics(filePath(file), []);
  const e = self.entries.get(id);
  if (e) e.gone = 'new';
  self.dirty = true;
}

function takeFile(self: PostPasses, file: string, text: string, fromStart: boolean): void {
  const id = postIdOfFile(file)!;
  self.dirty = true;
  let e = self.entries.get(id);
  // (also one that went and came back within a frame: its place may be taken)
  if (!e || e.gone) {
    let used = 0;
    for (const x of self.entries.values()) if (!x.gone) used++;
    if (used >= MAX_POST_FILES) {
      if (!self.waiting.has(id)) {
        const message = `too many post files: ${file} is not used (limit ${MAX_POST_FILES} files)`;
        self.d.onDiagnostics(filePath(file), [hostDiagnostic(file, message)]);
      }
      self.waiting.set(id, text);
      if (e) e.shown = ''; // what is shown now is the line above
      return;
    }
    if (!e) {
      self.entries.set(id, (e = createEntry(self, id, fromStart)));
      self.added = true;
    }
  }
  e.gone = false;
  const r = parsePostFile(file, text);
  if (!r.ok) {
    // the diagnostic shows the path beside the message
    e.problem = r.error.slice(`${filePath(file)}: `.length);
    return;
  }
  e.problem = null;
  e.file = r.file;
  retryMissingFileSlot(self.slots, r.file.shader);
}

function createEntry(self: PostPasses, id: string, fromStart: boolean): PostEntry {
  const e: PostEntry = {
    id,
    file: null,
    live: null,
    madeOf: null,
    params: null,
    removeParams: () => {},
    slots: [],
    packed: new Float32Array(POST_USER_PARAMS),
    options: {
      id,
      pipeline: (device) => (e.live ? pipelineFileSlot(self.slots, e.live.shader, device) : null),
      params: () => packParams(e),
      mix: () => (e.params?.vals['mix'] as number | undefined) ?? 1,
    },
    pass: null,
    resumes: self.renamedTo.delete(id) || fromStart,
    gone: false,
    problem: null,
    ignored: [],
    blocked: null,
    shown: '',
  };
  return e;
}

function packParams(e: PostEntry): Float32Array {
  const { packed, slots } = e;
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i]!;
    const v = s.fixed ?? e.params!.vals[s.id]!;
    if (typeof v === 'object') for (let k = 0; k < v.length; k++) packed[s.offset + k] = v[k]!;
    else packed[s.offset] = Number(v);
  }
  return packed;
}

function removeEntry(self: PostPasses, e: PostEntry): void {
  e.pass?.remove();
  removePostHistory(self.histories, e.id);
  const values = e.params ? movedValues(e.params) : new Map<string, ParamValue>();
  self.left.delete(e.id);
  if (values.size > 0) self.left.set(e.id, values);
  if (self.left.size > MAX_POST_FILES) self.left.delete(self.left.keys().next().value!);
  const gone = dropFileParams(e);
  if (gone.length > 0) self.d.onParamsGone?.(gone);
  showProblems(self, e, []);
  self.entries.delete(e.id);
}

// ---- once per host frame ----

/** Frame boundary: pipelines swap in; the graph and the live params follow the files. */
export function framePostPasses(self: PostPasses): void {
  const again = self.dirty && followFiles(self);
  if (self.gone.size > 0) reportGoneShaders(self);
  swapFileSlots(self.slots);
  followShaders(self);
  if (self.dirty) {
    self.dirty = again;
    refresh(self);
    syncFileSlots(self.slots, shadersInUse(self));
    tellShaders(self);
  }
  if (self.entries.size > 0) placePasses(self);
}

/**
 * The deleted files' passes go, and files that waited for a place come in. A rename is a deletion
 * and a new file in two messages: a frame between the two still draws the old pass. True = look
 * again at the next frame.
 */
function followFiles(self: PostPasses): boolean {
  let again = false;
  for (const e of [...self.entries.values()]) {
    if (e.gone === 'new' && !self.added) {
      e.gone = 'drawn';
      again = true;
    } else if (e.gone) removeEntry(self, e);
  }
  for (const id of [...self.waiting.keys()].sort()) {
    if (self.entries.size >= MAX_POST_FILES) break;
    const text = self.waiting.get(id)!;
    self.waiting.delete(id);
    self.d.onDiagnostics(filePath(postFileName(id)), []);
    takeFile(self, postFileName(id), text, false);
  }
  self.added = false;
  return again;
}

/** A shader's declaration goes live with its pipeline; a pass a throw had stopped tries again. */
function followShaders(self: PostPasses): void {
  for (const s of self.slots.slots.values()) {
    const rev = s.fragment.revision();
    if (rev === null) continue;
    const p = shaderOf(self.shaders, s.file);
    if (p.live === rev) continue;
    p.live = rev;
    p.declaration = p.compiled.get(rev) ?? null;
    for (const r of p.compiled.keys()) if (r <= rev) p.compiled.delete(r);
    self.dirty = true;
    for (const e of self.entries.values()) if (e.live?.shader === s.file) retryPass(self, e);
  }
}

/** If a throw had stopped the pass, it gets another try. */
function retryPass(self: PostPasses, e: PostEntry): void {
  const g = self.d.graph();
  if (g && graphErrors(g).some((x) => x.pass === nameOf(e))) resetGraphPass(g, nameOf(e));
}

const nameOf = (e: PostEntry) => `post:${e.id}`;

/** The diagnostics of deleted shader files (as `reportGoneShaders` of material-files.ts). */
function reportGoneShaders(self: PostPasses): void {
  for (const [file, shown] of self.gone) {
    const s = self.slots.slots.get(file);
    if (s && self.slots.referenced.has(file)) {
      if (shown || s.state === 'loading') continue;
      self.gone.set(file, true);
      if (self.slots.loadErrors.has(file)) continue; // said so already: it never was read
      const message = 'the file is gone: its last version is used until it comes back';
      self.slots.loadErrors.set(file, message);
      self.d.onDiagnostics(s.id, [hostDiagnostic(file, message)]);
      continue;
    }
    self.gone.delete(file);
    if (!s) continue;
    s.state = 'missing'; // looked for again when a pass names it anew
    if (!shown) continue;
    self.slots.loadErrors.delete(file);
    self.d.onDiagnostics(s.id, []);
  }
}

/** The GLSL files the passes' files name. */
function namedShaders(self: PostPasses): Set<string> {
  const named = new Set<string>();
  for (const e of self.entries.values()) if (e.file) named.add(e.file.shader);
  return named;
}

function tellShaders(self: PostPasses): void {
  const named = [...namedShaders(self)].sort();
  if (named.join() === self.named) return;
  self.named = named.join();
  self.d.onShaders?.(named);
}

/**
 * Every GLSL file the passes need: those their files name and, while there are slots for them,
 * those still drawn by a pass whose new shader has not compiled yet.
 */
function shadersInUse(self: PostPasses): Set<string> {
  const named = namedShaders(self);
  const all = new Set(named);
  for (const e of self.entries.values()) if (e.live) all.add(e.live.shader);
  return all.size > MAX_POST_SHADERS ? named : all;
}

const compiledOnce = (self: PostPasses, f: PostFile): boolean =>
  (self.shaders.get(f.shader)?.live ?? null) !== null;

/** Bring every pass's version, params and history up to date. */
function refresh(self: PostPasses): void {
  for (const e of self.entries.values()) {
    const drawn = e.live;
    // a new version whose shader never compiled waits while the drawn one still works
    if (e.file && (!e.live || compiledOnce(self, e.file) || !compiledOnce(self, e.live)))
      e.live = e.file;
    const { live } = e;
    // the shader a throw had stopped is not the pass's any more
    if (drawn && live !== drawn && live!.shader !== drawn.shader) retryPass(self, e);
    if (live) {
      const declaration = self.shaders.get(live.shader)?.declaration ?? null;
      if (e.madeOf?.live !== live || e.madeOf.declaration !== declaration)
        makeParams(self, e, live, declaration);
      if (!readsPrev(e)) dropHistory(self, e);
    }
  }
  // after every pass that needs none any more gave its history back
  for (const e of self.entries.values()) {
    if (readsPrev(e)) takeHistory(self, e);
    const running = e.blocked === null ? e.ignored : [e.blocked, ...e.ignored];
    showProblems(self, e, e.problem !== null ? [e.problem] : running);
  }
}

function makeParams(
  self: PostPasses,
  e: PostEntry,
  live: PostFile,
  declaration: PostFileDeclaration | null,
): void {
  const { decls, slots, problems } = postParamDecls(live, declaration);
  const schema = defineParams(`post.${e.id}`, decls);
  const { set, added, lost } = takeFileParams(self.d.params, e, schema);
  if (lost.length > 0) self.d.onParamsGone?.(lost);
  if (e.resumes) for (const id of added) resumeFileParam(self.saved, set, id);
  e.madeOf = { live, declaration };
  e.slots = slots;
  e.packed.fill(0);
  e.ignored = problems.map((p) => (p.startsWith('values.') ? `${p} (this value is ignored)` : p));
}

const readsPrev = (e: PostEntry): boolean => e.madeOf?.declaration?.reads.includes('prev') ?? false;

function dropHistory(self: PostPasses, e: PostEntry): void {
  e.blocked = null;
  delete e.options.history;
  removePostHistory(self.histories, e.id);
}

/** Tried again at every refresh, so also when another pass gives its history back. */
function takeHistory(self: PostPasses, e: PostEntry): void {
  e.blocked = null;
  try {
    e.options.history = addPostHistory(self.histories, e.id);
  } catch (err) {
    e.blocked = `the pass does not run: ${err instanceof Error ? err.message : String(err)}`;
  }
}

/** The graph follows: new passes, moved ones, on / off (every frame: the live params decide). */
function placePasses(self: PostPasses): void {
  const g = self.d.graph();
  const device = self.d.device();
  if (!g || !device) return;
  for (const e of self.entries.values()) {
    const { live, params } = e;
    if (!live || !params) continue;
    const priority = live.priority ?? 0;
    if (!e.pass) {
      const place = { point: live.point, priority };
      const remove = addPostPass(g, { ...place, pass: createUserPostPass(e.options) });
      e.pass = { remove, place, on: true };
    } else if (e.pass.place.point !== live.point || e.pass.place.priority !== priority) {
      e.pass.place = { point: live.point, priority };
      movePostPass(g, nameOf(e), e.pass.place);
    }
    const on =
      params.vals['enabled'] === true &&
      e.blocked === null &&
      pipelineFileSlot(self.slots, live.shader, device) !== null;
    if (on === e.pass.on) continue;
    e.pass.on = on;
    setGraphPassEnabled(g, nameOf(e), on);
  }
}

function showProblems(self: PostPasses, e: PostEntry, problems: readonly string[]): void {
  const key = problems.join('\n');
  if (key === e.shown) return;
  e.shown = key;
  const file = postFileName(e.id);
  self.d.onDiagnostics(
    filePath(file),
    problems.map((m) => hostDiagnostic(file, m)),
  );
}

// ---- for the engine service, the API (P4) and the export (P7) ----

/** Compile + apply `text` to function `post.<name>`; undefined = not a post pass's id. */
export function applyPostShader(
  self: PostPasses,
  id: string,
  text: string,
): Promise<ApplyOutcome> | undefined {
  const file = postShaderFileOf(id);
  if (file) self.gone.delete(file); // the text is the user's now
  return applyFileSlot(self.slots, id, text);
}

/** A live value of the previous page (P403) nobody declares yet. False = not a post pass's. */
export function savePostPassValue(self: PostPasses, id: string, value: ParamValue): boolean {
  if (!id.startsWith('post.')) return false;
  self.saved.set(id, value);
  return true;
}

/**
 * M4R: the file of pass `from` is that of `to` now: the live values that are not the file's go on as
 * `to`'s. The folder watch may have told of the old file, the new one, or neither yet.
 */
export function renamePostPassLive(self: PostPasses, from: string, to: string): void {
  if (from === to) return;
  const old = self.entries.get(from)?.params;
  const values = old ? movedValues(old) : (self.left.get(from) ?? new Map<string, ParamValue>());
  self.left.delete(from);
  const e = self.entries.get(to);
  if (e) e.resumes = true;
  else self.renamedTo.add(to);
  moveFileValues(self.saved, `post.${from}`, `post.${to}`, values, e?.params ?? null);
}

/** Scene restart: the live values go back to the files'. */
export function restartPostPasses(self: PostPasses): void {
  self.saved.clear();
  self.left.clear();
  for (const e of self.entries.values()) if (e.params) resetParams(e.params);
}

/** RX1: what the passes still wait for (names for the export's progress). */
export function pendingPostPasses(self: PostPasses): string[] {
  const named = new Set<string>();
  for (const e of self.entries.values()) if (e.file && !e.gone) named.add(e.file.shader);
  return [...(self.listed ? [] : [`${POST_DIR}/`]), ...pendingFileSlots(self.slots, named)];
}

/** G5P4: what became of the files of pass `id` (what the API answers after its own save). */
export function statePostPass(self: PostPasses, id: string): ShaderDocState {
  const none = { revision: null, errors: [], warnings: [] };
  if (self.waiting.has(id)) return { ...none, state: 'waiting' };
  const e = self.entries.get(id);
  if (!e || e.gone) return { ...none, state: 'pending' };
  const at = `${filePath(postFileName(id))}: `;
  if (e.problem !== null) return { ...none, state: 'failed', errors: [at + e.problem] };
  const { shader } = e.file!;
  const slot = self.slots.slots.get(shader);
  const revision = slot?.fragment.revision() ?? null;
  const warnings = e.ignored.map((m) => at + m);
  if (self.dirty || slot?.state === 'wait' || pendingFileSlots(self.slots, [shader]).length > 0)
    return { state: 'pending', revision, errors: [], warnings };
  const g = self.d.graph();
  const threw = g ? graphErrors(g).filter((x) => x.pass === nameOf(e)) : [];
  const shown = self.shaders.get(shader)?.shown ?? [];
  const unread = shown.length > 0 ? undefined : self.slots.loadErrors.get(shader);
  const errors = [
    ...(unread === undefined ? [] : [`${filePath(shader)}: ${unread}`]),
    ...shown.map(
      (x) =>
        `${filePath(shader)}${x.position ? `:${x.position.line}:${x.position.col}` : ''}: ${x.message}`,
    ),
    ...(e.blocked === null ? [] : [at + e.blocked]),
    ...threw.map((x) => `${nameOf(e)}: ${x.message}`),
  ];
  return { state: errors.length > 0 ? 'failed' : 'ready', revision, errors, warnings };
}

export type PostPassInfo = {
  id: string;
  /** The version that runs (null: the file never parsed). */
  file: PostFile | null;
  /** The declaration of its shader's live pipeline (null: never compiled). */
  declaration: PostFileDeclaration | null;
  /** Where the graph has it now. */
  point: PostFilePoint | null;
  priority: number | null;
  /** On in the graph (a pass that threw is still "on": `HostStats.failedPasses`). */
  on: boolean;
  /** The live params by id inside the pass, `enabled` and `mix` included. */
  values: Record<string, ParamValue>;
  /** What its file's diagnostics say now. */
  problems: string[];
};

export interface PostPassesStats extends FileSlotsStats {
  passes: PostPassInfo[];
  /** Ids of the files over the limit. */
  waiting: string[];
  /** Pipelines built since the start (a change of a `.post.json` alone adds none). */
  builds: number;
  historyBytes: number;
}

export function statsPostPasses(self: PostPasses): PostPassesStats {
  return {
    ...statsFileSlots(self.slots),
    passes: [...self.entries.values()].map((e) => ({
      id: e.id,
      file: e.live,
      declaration: e.madeOf?.declaration ?? null,
      point: e.pass?.place.point ?? null,
      priority: e.pass?.place.priority ?? null,
      on: e.pass?.on ?? false,
      values: { ...e.params?.vals },
      problems: e.shown === '' ? [] : e.shown.split('\n'),
    })),
    waiting: [...self.waiting.keys()].sort(),
    builds: self.slots.builds,
    historyBytes: postHistoryBytes(self.histories),
  };
}

export function disposePostPasses(self: PostPasses): void {
  for (const e of [...self.entries.values()]) removeEntry(self, e);
  disposePostHistories(self.histories);
  disposeFileSlots(self.slots);
}
