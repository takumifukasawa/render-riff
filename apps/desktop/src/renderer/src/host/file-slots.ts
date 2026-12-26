/**
 * File-backed pipeline slots of the output window: one user pipeline per GLSL file the scene uses.
 * Two families run on it: the SDF maps (sdf-maps.ts, T416) and the material shaders
 * (material-files.ts, M2b). What differs between them is data (`FileSlotFamily`).
 *
 * A slot is a `UserFragment` (render-graph user-fragment.ts) behind its own apply controller, so
 * every file has its own revisions, GLSL-line diagnostics and last good pipeline: a failing edit
 * of one file keeps that file's last good pipeline and never touches another file's objects.
 *
 * `syncFileSlots(files)` (on a scene change) creates the slots of new files; once the start restore
 * is done (`ready`), a file nobody applied yet (no saved last-good source, no editor apply) is
 * loaded through the sketch files API and applied. `swapFileSlots` runs at every host frame
 * boundary.
 * R411 (review 4b A3 / F4): at most `limit` slots; a file over it gets one error diagnostic on its
 * function id and no slot, unless a slot out of use can go (`reuseSlots`). An auto-load that could not read the file (diagnostic on the id), or
 * whose apply failed for a reason other than the code (the device was lost / recovering, the
 * compiler host was down), waits and is tried again at a frame boundary after a backoff (once the
 * device is back), not on every scene change. A compile failure or a pipeline error on a live
 * device is the code's: it waits for the user's edit.
 * Plain data + functions.
 */
import { createUserFragment, type UserFragment } from '@render-riff/render-graph/standard';
import type { CompileRequest, CompileResponse } from '../../../shared/compiler-protocol';
import type { SketchApi } from '../../../shared/preload-api';
import type { EditorDiagnostic } from '../editor/diagnostics';
import {
  createApplyController,
  type ApplyController,
  type ApplyOutcome,
} from '../live/apply-controller';
import { shaderVariantOf } from '../../../shared/shader-variant';
import { freeSavedSlot, hasSpareSlot } from './file-slots-room';

/** What a family of file-backed slots is. */
export type FileSlotFamily = {
  /** Console tag and pipeline label. */
  readonly tag: string;
  readonly label: string;
  /** The project folder of the files. */
  readonly folder: string;
  readonly limit: number;
  readonly isFile: (file: string) => boolean;
  /** Function id of a file, and the file of a function id (null = another family's). */
  readonly idOf: (file: string) => string;
  readonly fileOf: (id: string) => string | null;
  /** Compile fragment id (selects the template). */
  readonly fragmentIdOf: (file: string) => string;
  /** Path shown in diagnostics. */
  readonly displayPath: (file: string) => string;
  readonly overLimitMessage: (file: string) => string;
  readonly build: (
    device: GPUDevice,
    fragment: GPUShaderModule,
    wgsl: string,
  ) => Promise<GPURenderPipeline>;
  /**
   * A missing file is created with this text. Null: it is reported once and read again only when it
   * is referenced anew or `retryMissingFileSlot` asks (nothing polls for it), at most once per
   * `FILE_SLOT_RETRY_MS`: an earlier wish waits for that.
   */
  readonly fallback: string | null;
  /**
   * The file on disk is read even when a saved source was restored, and wins over it (the restored
   * text stays when the file's fails). False: a saved source wins, the file is not read.
   */
  readonly fileFirst: boolean;
  /**
   * When every slot is taken, one that no referenced file uses is given up for a new file, and the
   * over-limit diagnostic of a file goes when the scene stops using it. `true`: at once, and what is
   * said about a file nothing uses is hidden (`fileFirst` families: the file has the text). `'saved'`:
   * only one whose texts are all on disk (file-slots-room.ts), so the new file waits for a read.
   */
  readonly reuseSlots: true | 'saved';
};

export type FileSlot = {
  readonly file: string;
  readonly id: string;
  readonly fragment: UserFragment;
  readonly controller: ApplyController;
  /**
   * `idle`: not loaded yet; `loading`: an auto-load is in flight; `done`: applied, or an apply /
   * a saved source owns it, or its code failed (the user's edit comes next); `wait`: the
   * auto-load failed for a reason that is not the code (retried after `retryAt`, R411);
   * `missing`: no such file (`fallback: null` only).
   */
  state: 'idle' | 'loading' | 'done' | 'wait' | 'missing';
  retryAt: number;
  /** `missing`, and asked for since the last look: looked for again at `retryAt`. */
  wanted: boolean;
  /** The wait is for the GPU device (a failed apply), not for the file (a failed read). */
  needsDevice: boolean;
  failures: number;
  /** Bumped by every load / outside change / apply: an older one in flight stops. */
  job: number;
  /** A load of the file was started (`fileFirst`). */
  asked: boolean;
  /** The file changed outside the app: its text runs whatever `hasSource` says. */
  changed: boolean;
  /** A rename moved the running text here and the folder has not told of the file (file-slot-rename.ts). */
  moved: boolean;
  /** The text of the latest apply, whatever became of it. */
  tried: string | null;
  /** Applies of the user that have not ended. */
  applying: number;
  /** A user's apply that failed because the device was lost: applied again on the new one. */
  again: string | null;
  /** The last-good text is still to be built on a new device (`restoreFileSlots`). */
  restore: 'no' | 'wanted' | 'running';
  restoreRun: number;
  restoreAt: number;
  restoreFailures: number;
  /** What the controller says about the file, and whether it is about the last-good text only. */
  shown: readonly EditorDiagnostic[];
  ofLastGood: boolean;
  /** Nothing uses the file any more: what is said about it waits until something does. */
  hidden: boolean;
};

/** First retry delay of a waiting auto-load (doubles per failure, up to the max). */
export const FILE_SLOT_RETRY_MS = 1000;
export const FILE_SLOT_RETRY_MAX_MS = 30_000;

export interface FileSlotsDeps {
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
  /**
   * The text `id` runs now: built again after a device loss, and with `fileFirst` a file with the
   * same text is not applied again.
   */
  appliedText?: (id: string) => string | undefined;
  /** The start left `id` out: the one before did not survive it. */
  skipped?: (id: string) => boolean;
  /** An auto-load applied `text` (the service records it for last-good). */
  onAutoApplied?: (id: string, text: string) => void;
  /** The slot of `id` was given up (the service forgets its source). */
  onReleased?: (id: string) => void;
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

export type FileSlots = {
  readonly family: FileSlotFamily;
  readonly d: FileSlotsDeps;
  readonly slots: Map<string, FileSlot>;
  /** Auto-loads that failed to read the file (warned once per file). */
  readonly loadErrors: Map<string, string>;
  /** Files the scene references over the limit (no slot; reported once each). */
  readonly overLimit: Set<string>;
  /** The files of the last `sync` (only those are retried). */
  referenced: ReadonlySet<string>;
  /** Pipelines handed to the GPU to build since the start. */
  builds: number;
  /** `reuseSlots: 'saved'`: the searches for a slot, one after the other. */
  room: Promise<unknown>;
  /** One for the referenced files without a slot is under way. */
  seeking: boolean;
  disposed: boolean;
};

export function createFileSlots(family: FileSlotFamily, d: FileSlotsDeps): FileSlots {
  return {
    family,
    d,
    slots: new Map(),
    loadErrors: new Map(),
    overLimit: new Set(),
    referenced: new Set(),
    builds: 0,
    room: Promise.resolve(),
    seeking: false,
    disposed: false,
  };
}

const hostDiagnostic = (self: FileSlots, file: string, message: string): EditorDiagnostic[] => [
  { path: self.family.displayPath(file), stage: 'Host', message, range: null },
];

/**
 * The slot of `file` (created on first use). Null for a bad file name, or for a new file while
 * every slot is taken.
 */
export function fileSlot(self: FileSlots, file: string): FileSlot | null {
  const { family, d } = self;
  if (!family.isFile(file)) return null;
  const s = self.slots.get(file);
  if (s) return s;
  if (self.slots.size >= family.limit && !freeUnusedSlot(self)) return null;
  const id = family.idOf(file);
  const fragment = createUserFragment({
    label: `${family.label} ${file}`,
    device: d.device,
    acquire: d.acquire,
    build: (device, module, wgsl) => {
      self.builds++;
      return family.build(device, module, wgsl);
    },
  });
  const say = (list: readonly EditorDiagnostic[]) => {
    const { restore, shown, ofLastGood } = made;
    if (restore === 'running') {
      // the last-good text comes back: what is said about a newer one stays
      if (list.length > 0 ? shown.length > 0 && !ofLastGood : !ofLastGood) return;
      if (list.length > 0 && self.loadErrors.has(file)) return;
    }
    made.shown = list;
    made.ofLastGood = restore === 'running' && list.length > 0;
    if (!made.hidden) d.onDiagnostics(id, list);
  };
  const controller = createApplyController({
    compile: d.compile,
    applyCompute: (wgsl, rev) => fragment.apply(wgsl, rev),
    supersede: (rev) => fragment.supersede(rev),
    onDiagnostics: say,
    sketchPath: `${family.folder}/${file}`,
    displayPath: family.displayPath(file),
    fragmentId: family.fragmentIdOf(file),
  });
  const made: FileSlot = {
    file,
    id,
    fragment,
    controller,
    state: 'idle',
    retryAt: 0,
    wanted: false,
    needsDevice: false,
    failures: 0,
    job: 0,
    asked: false,
    changed: false,
    moved: false,
    tried: null,
    applying: 0,
    again: null,
    restore: 'no',
    restoreRun: 0,
    restoreAt: 0,
    restoreFailures: 0,
    shown: [],
    ofLastGood: false,
    hidden: false,
  };
  self.slots.set(file, made);
  return made;
}

function giveUpSlot(self: FileSlots, s: FileSlot): void {
  releaseFileSlot(self, s.file);
  self.d.onReleased?.(s.id);
}

/** `reuseSlots: true`: give up one slot no referenced file uses. */
function freeUnusedSlot(self: FileSlots): boolean {
  if (self.family.reuseSlots !== true) return false;
  for (const s of self.slots.values()) {
    if (self.referenced.has(s.file) || s.state === 'loading') continue;
    giveUpSlot(self, s);
    return true;
  }
  return false;
}

/** `reuseSlots: 'saved'`: whether a search for a slot may find one. */
const mayFindRoom = (self: FileSlots) => self.family.reuseSlots === 'saved' && hasSpareSlot(self);

/** The slot of `file` once there is room for it (null: there is none). Asked in order, answered in order. */
function slotWithRoom(self: FileSlots, file: string): Promise<FileSlot | null> {
  const found = self.room.then(async () => {
    while (!self.disposed) {
      const s = fileSlot(self, file);
      if (s) return s;
      if (!(await freeSavedSlot(self, (x) => giveUpSlot(self, x)))) break;
    }
    return null;
  });
  self.room = found;
  return found;
}

/** Look for a slot for the referenced files that have none; refuse them when there is none. */
function seekRoom(self: FileSlots): void {
  if (self.seeking) return;
  self.seeking = true;
  self.room = self.room.then(async () => {
    const freed =
      self.slots.size < self.family.limit ||
      (await freeSavedSlot(self, (x) => giveUpSlot(self, x)));
    self.seeking = false;
    if (self.disposed) return;
    if (freed)
      syncFileSlots(self, self.referenced); // (the next one seeks again)
    else for (const file of self.referenced) if (!self.slots.has(file)) refuseFile(self, file);
  });
}

/** A compile ended: its slot may be the one a refused file needs. */
function compileEnded(self: FileSlots): void {
  if (self.disposed || self.overLimit.size === 0 || !mayFindRoom(self)) return;
  self.overLimit.clear();
  seekRoom(self);
}

/** `file` gets no slot: said once. */
function refuseFile(self: FileSlots, file: string): void {
  const { family, d } = self;
  if (!family.isFile(file) || self.overLimit.has(file)) return;
  self.overLimit.add(file);
  const message = family.overLimitMessage(file);
  console.warn(`[${family.tag}] ${message}`);
  d.onDiagnostics(family.idOf(file), hostDiagnostic(self, file, message));
}

/** Compile + apply `text` to function `id`; undefined = not an id of this family. */
export function applyFileSlot(
  self: FileSlots,
  id: string,
  text: string,
): Promise<ApplyOutcome> | undefined {
  const file = self.family.fileOf(id);
  if (!file || !self.family.isFile(file)) return undefined;
  const refused = () => new Error(self.family.overLimitMessage(file));
  const s = fileSlot(self, file);
  if (s) return applyToSlot(self, s, text);
  if (!mayFindRoom(self)) throw refused();
  return slotWithRoom(self, file).then((made) => {
    if (!made) throw refused();
    return applyToSlot(self, made, text);
  });
}

function applyToSlot(self: FileSlots, s: FileSlot, text: string): Promise<ApplyOutcome> {
  s.state = 'done';
  s.changed = false;
  s.job++;
  s.again = null;
  s.hidden = false;
  self.loadErrors.delete(s.file);
  noteApply(s, text);
  return applyText(self, s, text);
}

/** `text` goes to the controller: a last-good text on its way back stops and speaks no more. */
function noteApply(s: FileSlot, text: string): void {
  s.tried = text;
  if (s.restore === 'running') s.restore = 'wanted';
}

/** An apply of the user's; one the device loss ended waits for the new device. */
async function applyText(self: FileSlots, s: FileSlot, text: string): Promise<ApplyOutcome> {
  const { job } = s;
  const before = self.d.device();
  s.applying++;
  try {
    const o = await s.controller.apply(text);
    if (o.status === 'gpu-failed' && s.job === job && deviceLost(self, before)) s.again = text;
    return o;
  } finally {
    s.applying--;
    compileEnded(self);
  }
}

/** Whether an apply that started on `before` could not have worked. */
const deviceLost = (self: FileSlots, before: GPUDevice | null) =>
  before === null || self.d.device() !== before;

/**
 * PB07 (Q131 follow-up): the slot of `file` is no longer needed (the file was renamed away): its
 * pipeline is disposed and the slot is freed, so a long session of renames never fills the slots
 * with names nothing uses. An auto-load in flight for it stops (the state leaves `loading`).
 * False when there was no slot.
 */
export function releaseFileSlot(self: FileSlots, file: string): boolean {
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

/**
 * G5R: give up the slots of the files nothing references that are not in the folder any more
 * (also those of the function ids in `ids`, which may have no slot). Returns the files.
 */
export async function releaseGoneFileSlots(
  self: FileSlots,
  ids: Iterable<string>,
): Promise<string[]> {
  const { fileOf, isFile } = self.family;
  const named = [...ids].map(fileOf).filter((f): f is string => f !== null && isFile(f));
  const known = [...new Set([...self.slots.keys(), ...named])];
  if (!self.d.sketch || known.every((f) => self.referenced.has(f))) return [];
  const listed = await self.d.sketch.list(self.family.folder).catch(() => null);
  if (!listed || self.disposed) return [];
  const gone = known.filter(
    (f) => !self.referenced.has(f) && !listed.includes(f) && self.slots.get(f)?.state !== 'loading',
  );
  for (const file of gone) {
    releaseFileSlot(self, file);
    self.d.onReleased?.(self.family.idOf(file));
  }
  return gone;
}

/**
 * The file of this family a compile was for (null: another function's, also one a project keeps in
 * this folder: the grade as `post/my-grade.glsl`). Of either variant (M4T).
 */
export function compiledFileOf(
  { family }: FileSlots,
  t: { sketchPath: string; fragmentId: string },
): string | null {
  const file = t.sketchPath.slice(family.folder.length + 1);
  const mine = t.sketchPath === `${family.folder}/${file}` && family.isFile(file);
  return mine && family.fragmentIdOf(file) === shaderVariantOf(t.fragmentId).fragmentId
    ? file
    : null;
}

/** The scene references `files`: create their slots; auto-load the ones nobody applied. */
export function syncFileSlots(self: FileSlots, files: Iterable<string>): void {
  const { family, d } = self;
  const referenced = new Set(files);
  const before = self.referenced;
  self.referenced = referenced;
  for (const file of [...self.overLimit])
    if (!referenced.has(file)) {
      self.overLimit.delete(file);
      d.onDiagnostics(family.idOf(file), []);
    }
  const unused = [...before].filter((file) => !referenced.has(file));
  if (family.reuseSlots === true) for (const file of unused) hideFileSlot(self, file);
  // a refused file looks for room again when another one went out of use
  else if (unused.length > 0 && mayFindRoom(self)) self.overLimit.clear();
  for (const file of referenced) {
    const s = fileSlot(self, file);
    if (!s) {
      if (!family.isFile(file) || self.overLimit.has(file)) continue;
      if (mayFindRoom(self)) seekRoom(self);
      else refuseFile(self, file);
      continue;
    }
    self.overLimit.delete(file);
    if (s.hidden) {
      s.hidden = false;
      if (s.shown.length > 0) d.onDiagnostics(s.id, s.shown);
    }
    if (!before.has(file) && lookAgain(self, s)) noteMissing(self, s);
    // `fileFirst`: a slot the start restore made has not read its file yet
    if (s.state === 'idle' || (family.fileFirst && s.state === 'done' && !s.asked))
      void autoLoad(self, s);
  }
}

/** G5R: nothing uses `file` any more: its diagnostics go (and come back when something does). */
function hideFileSlot(self: FileSlots, file: string): void {
  const s = self.slots.get(file);
  if (!s) return;
  s.hidden = true;
  // never read: read again, and said again, when it is used anew
  const unread = self.loadErrors.delete(file);
  if (unread && s.state === 'done') s.state = 'idle';
  if (unread || s.shown.length > 0) self.d.onDiagnostics(s.id, []);
}

/** The file cannot run, for a reason that is not its code: said once. */
function noteLoadError(self: FileSlots, s: FileSlot, reason: string, message: string): void {
  if (!self.loadErrors.has(s.file)) {
    console.warn(`[${self.family.tag}] ${message}`);
    if (!s.hidden) self.d.onDiagnostics(s.id, hostDiagnostic(self, s.file, message));
  }
  self.loadErrors.set(s.file, reason);
}

const noteUnreadable = (self: FileSlots, s: FileSlot, why: string) =>
  noteLoadError(self, s, why, `cannot load ${self.family.displayPath(s.file)}: ${why}`);

const noteMissing = (self: FileSlots, s: FileSlot) => noteUnreadable(self, s, 'no such file');

const SKIPPED =
  'not loaded: the app did not survive the last start or load with this shader (a crash or a GPU hang); change the file, or apply it again, to run it';

/** An auto-load ends without reading the file: somebody else's text owns the function. */
function ownedSlot(self: FileSlots, s: FileSlot): void {
  s.state = 'done';
  if (s.tried === null && self.d.skipped?.(s.id)) noteLoadError(self, s, SKIPPED, SKIPPED);
}

const now = (self: FileSlots) => (self.d.now ?? Date.now)();

export const backoff = (failures: number): number =>
  Math.min(FILE_SLOT_RETRY_MS * 2 ** failures, FILE_SLOT_RETRY_MAX_MS);

/** The auto-load failed for a reason that is not the code: try again after a backoff. */
function waitSlot(self: FileSlots, s: FileSlot, needsDevice: boolean): void {
  s.state = 'wait';
  s.needsDevice = needsDevice;
  s.retryAt = now(self) + backoff(s.failures++);
}

/** Whether the folder lists no `file` (a listing that fails says nothing: false). */
async function isMissing(self: FileSlots, file: string): Promise<boolean> {
  try {
    return !(await self.d.sketch!.list(self.family.folder)).includes(file);
  } catch {
    return false;
  }
}

async function autoLoad(self: FileSlots, s: FileSlot): Promise<void> {
  await loadFile(self, s);
  compileEnded(self);
}

async function loadFile(self: FileSlots, s: FileSlot): Promise<void> {
  const { family, d } = self;
  s.asked = true;
  s.state = 'loading';
  const job = ++s.job;
  const owned = () => !s.changed && d.hasSource(s.id);
  await d.ready().catch(() => {});
  // `fileFirst`: the restore applied its saved text meanwhile; the file is still read
  const restored = family.fileFirst && self.slots.get(s.file) === s && !owned();
  if (restored && (s.state as FileSlot['state']) === 'done') {
    s.state = 'loading';
    s.job = job;
  }
  const mine = () => s.state === 'loading' && s.job === job;
  if (!mine()) return; // an apply came first
  if (self.disposed || owned() || !d.sketch) return ownedSlot(self, s);
  let text: string;
  try {
    text = await (family.fallback === null
      ? d.sketch.load(family.folder, s.file)
      : d.sketch.load(family.folder, s.file, family.fallback));
  } catch (e) {
    const missing = family.fallback === null && (await isMissing(self, s.file));
    if (!mine()) return;
    if (missing) {
      s.state = 'missing';
      s.wanted = false;
      s.retryAt = now(self) + FILE_SLOT_RETRY_MS;
      noteMissing(self, s);
      return;
    }
    noteUnreadable(self, s, e instanceof Error ? e.message : String(e));
    waitSlot(self, s, false);
    return;
  }
  // an editor apply may have arrived while the file was read: it wins
  if (!mine()) return;
  if (self.disposed || owned()) return ownedSlot(self, s);
  await applyFileText(self, s, text, job);
}

/** Apply the text of the slot's file (guarded: it runs without anybody having asked for it). */
async function applyFileText(
  self: FileSlots,
  s: FileSlot,
  text: string,
  job: number,
): Promise<void> {
  const { d } = self;
  const mine = () => s.state === 'loading' && s.job === job;
  const unread = self.loadErrors.delete(s.file);
  // (a text that runs is applied again after a failed edit: that edit's diagnostics go)
  const device = d.device();
  const runs =
    device !== null && s.fragment.current(device) !== null && d.appliedText?.(s.id) === text;
  if (self.family.fileFirst && runs && s.tried === text) {
    s.state = 'done'; // runs already (the restored source)
    if (unread) d.onDiagnostics(s.id, []);
    return;
  }
  const before = d.device();
  const run = async (): Promise<ApplyOutcome['status']> => {
    // an editor apply that arrived while the guard saved: it wins (no older text over it)
    if (!mine() || self.disposed) return 'stale';
    noteApply(s, text);
    try {
      return (await s.controller.apply(text)).status;
    } catch {
      return 'host-error';
    }
  };
  let status: ApplyOutcome['status'];
  try {
    status = d.guardAutoApply ? await d.guardAutoApply(s.id, text, run) : await run();
  } catch {
    status = 'host-error';
  }
  if (!mine()) return;
  if (status === 'applied') {
    s.state = 'done';
    s.failures = 0;
    d.onAutoApplied?.(s.id, text);
    return;
  }
  // the code's own failure (or a newer apply / teardown owns the slot): no retry
  const codeFailed =
    status === 'compile-failed' || (status === 'gpu-failed' && !deviceLost(self, before));
  if (codeFailed || status === 'stale' || status === 'disposed') s.state = 'done';
  else waitSlot(self, s, true); // device lost / recovering, compiler host down (F4)
}

/** The file changed outside the app: apply its text. False = no slot uses it. */
export function changedFileSlot(self: FileSlots, file: string, text: string): boolean {
  const s = self.slots.get(file);
  if (!s || self.disposed) return false;
  s.state = 'loading';
  s.asked = true;
  s.changed = true;
  void applyFileText(self, s, text, ++s.job);
  return true;
}

/**
 * M4T: the text of `file` is to be compiled again (it is compiled as another variant now); what runs
 * stays until then. False = not now: a compile is in flight.
 */
export function rebuildFileSlot(self: FileSlots, file: string): boolean {
  const s = self.slots.get(file);
  const text = s?.tried;
  if (!s || text == null || self.disposed || s.state === 'wait') return true;
  if (s.state === 'loading' || s.applying > 0 || s.restore === 'running') return false;
  s.state = 'loading';
  s.tried = null; // (the same text that runs already would not be applied)
  void applyFileText(self, s, text, ++s.job);
  return true;
}

/** Look for a missing file again at the next `sync` (something that names it was read again). */
export function retryMissingFileSlot(self: FileSlots, file: string): void {
  const s = self.slots.get(file);
  if (s) lookAgain(self, s);
}

/**
 * A missing file is asked for: read at the next `sync`, or (true) at a frame once its last look is
 * old enough.
 */
function lookAgain(self: FileSlots, s: FileSlot): boolean {
  if (s.state !== 'missing') return false;
  s.wanted = now(self) < s.retryAt;
  if (!s.wanted) s.state = 'idle';
  return s.wanted;
}

/**
 * The host has a new device: every slot's pipeline is gone. What arrived while the device was lost
 * (a file that waits, an apply of the user) goes first; the last-good text is built only where that
 * does not run, and never hides what is said about the newer text (`restoreSlot`).
 */
export function restoreFileSlots(self: FileSlots): void {
  for (const s of self.slots.values()) {
    s.restore = 'wanted';
    s.restoreAt = 0;
    s.restoreFailures = 0;
    if (s.state === 'wait' && s.needsDevice) s.retryAt = 0;
  }
}

/** Build the last-good text of `s` on this device, unless something newer runs or is on its way. */
async function restoreSlot(self: FileSlots, s: FileSlot): Promise<void> {
  const { d } = self;
  const device = d.device();
  if (device === null || s.state === 'loading' || s.applying > 0) return;
  const text = d.appliedText?.(s.id);
  if (text === undefined || s.fragment.current(device) !== null) {
    s.restore = 'no';
    return;
  }
  if (s.restoreAt > 0 && now(self) < s.restoreAt) return;
  s.restore = 'running';
  const run = ++s.restoreRun;
  const status = await s.controller.apply(text).then(
    (o) => o.status,
    () => 'host-error' as const,
  );
  if (s.restore !== 'running' || s.restoreRun !== run) return; // a newer apply or device
  const codeFailed =
    status === 'compile-failed' || (status === 'gpu-failed' && !deviceLost(self, device));
  s.restore = status === 'applied' || status === 'disposed' || codeFailed ? 'no' : 'wanted';
  if (status === 'host-error') s.restoreAt = now(self) + backoff(s.restoreFailures++);
}

/** Frame boundary: swap staged pipelines in (every slot); start the retries that are due. */
export function swapFileSlots(self: FileSlots): void {
  for (const s of self.slots.values()) s.fragment.swap();
  if (self.disposed) return;
  if (self.d.device() !== null)
    for (const s of self.slots.values()) {
      const text = s.again;
      if (text === null) continue;
      s.again = null;
      s.state = 'loading';
      void applyFileText(self, s, text, ++s.job);
    }
  let t: number | null = null;
  for (const s of self.slots.values()) {
    const waits = s.state === 'wait' || (s.state === 'missing' && s.wanted);
    if (!waits || !self.referenced.has(s.file)) continue;
    if (s.state === 'wait' && s.needsDevice && self.d.device() === null) continue; // still recovering
    t ??= now(self);
    if (t >= s.retryAt) void autoLoad(self, s);
  }
  for (const s of self.slots.values()) if (s.restore === 'wanted') void restoreSlot(self, s);
}

/**
 * RX1: the files among `files` (the scene's references now) whose first compile has not ended: not
 * looked at yet, or being loaded / applied. A file that failed (its code, its read, a retry
 * waiting) or that has no slot (bad name, over the limit) is not pending.
 */
export function pendingFileSlots(self: FileSlots, files: Iterable<string>): string[] {
  const out: string[] = [];
  for (const file of new Set(files)) {
    if (!self.family.isFile(file) || self.overLimit.has(file)) continue;
    const state = self.slots.get(file)?.state ?? 'idle';
    if (state === 'idle' || state === 'loading') out.push(file);
  }
  return out;
}

/** The last good pipeline of `file` on `device` (null = not compiled yet). */
export function pipelineFileSlot(
  self: FileSlots,
  file: string,
  device: GPUDevice,
): GPURenderPipeline | null {
  return self.slots.get(file)?.fragment.current(device) ?? null;
}

export interface FileSlotsStats {
  files: { file: string; id: string; revision: number | null; state: FileSlot['state'] }[];
  loadErrors: Record<string, string>;
  /** Referenced files over the limit (not loaded). */
  overLimit: string[];
}

export function statsFileSlots(self: FileSlots): FileSlotsStats {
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

export function disposeFileSlots(self: FileSlots): void {
  self.disposed = true;
  for (const s of self.slots.values()) s.fragment.dispose();
  self.slots.clear();
}
