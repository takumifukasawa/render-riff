import { watch, type FSWatcher } from 'node:fs';
import {
  link,
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { dirname } from 'node:path';
import { MAX_CODE_BYTES } from '../shared/ipc-validation';
import type { SketchReplaceResult } from '../shared/preload-api';
import { assertRealInside, projectPath } from './project-root';

export const SKETCH_FILE = 'acceleration.glsl';

/** Largest `.cube` LUT read (a 33^3 grade LUT is about 1 MB); shader text uses the 256 KB IPC cap. */
export const MAX_CUBE_BYTES = 4 * 1024 * 1024;

/**
 * Read a sketch file, refusing one above the cap (the text must be able to come back through the
 * save / compile IPC, which is capped at 256 KB; a LUT has its own larger cap). A LUT that is, or
 * sits in, a symbolic link is refused, as the file listing skips it (nothing outside the
 * sketch folders is read through the grade LUT field; the error is not ENOENT, so no fallback is
 * written over the link).
 */
export async function readCapped(root: string, path: string, file: string): Promise<string> {
  const lut = file.endsWith('.cube');
  const limit = lut ? MAX_CUBE_BYTES : MAX_CODE_BYTES;
  if (lut) {
    const [dirStat, fileStat] = await Promise.all([lstat(dirname(path)), lstat(path)]);
    if (dirStat.isSymbolicLink() || fileStat.isSymbolicLink())
      throw new Error(`sketch file ${file} refused: a LUT may not be a symbolic link`);
  }
  await assertRealInside(root, path); // RV01: no link out of the project folder (any file)
  const { size } = await stat(path);
  if (size > limit)
    throw new Error(`sketch file ${file} too large (${size} bytes, limit ${limit} bytes)`);
  return readFile(path, 'utf8');
}

/**
 * Valid default for the template signature `vec3 acceleration(vec3, vec3, float)`: the same text as
 * the engine's built-in default (renderer fixtures/acceleration-default.glsl) and the committed
 * sketches/default/acceleration.glsl, pinned by sketch-files.test.ts (U09: the old swirl - 0.1 *
 * velocity grew without bound in f32 within ~3 min).
 */
export const DEFAULT_ACCELERATION = `// Default acceleration: spring toward the origin, steer toward a swirl around +Y,
// and a time-varying sine flow so the motion is visible. The flow depends on all three
// coordinates, so neighbouring particles keep drifting apart: without it every particle
// ends on one trajectory after ~10 min and the GPU stalls drawing them into the same
// pixels (P01, default-spread.test.ts).
vec3 acceleration(vec3 position, vec3 velocity, float time) {
    vec3 toCenter = -position * 1.5;
    vec3 swirl = cross(vec3(0.0, 1.0, 0.0), position) * 1.2;
    vec3 flow = vec3(
        sin(position.y * 3.0 + time),
        sin(position.z * 3.0 + time * 1.3),
        sin(position.x * 3.0 + time * 0.7)
    );
    return toCenter + (swirl - velocity) * 0.6 + flow;
}
`;

const NAME_RE = /^[A-Za-z0-9_-]+$/;
/** A sketch directory holds one file per editable function (T309); this is what a file may be named. G0d: `vfx/<id>.vfx.json` effect files are read (and copied from the built-in when missing) through the same load. M2b, G5P3: so are `materials/<id>.material.json` and `post/<id>.post.json` files (never created by a load). */
export const SKETCH_FILE_RE =
  /^[A-Za-z0-9_-]{1,64}\.(glsl|cube|vfx\.json|material\.json|post\.json)$/;

interface WatchEntry {
  watcher: FSWatcher;
  listeners: Set<(change: SketchChange) => void>;
  /** The pending check (undefined: none). */
  timer?: NodeJS.Timeout | undefined;
}

export interface SketchChange {
  name: string;
  /** Absent for the default file (`acceleration.glsl`). */
  file?: string;
  text: string;
}
/**
 * Reads/writes `<root>/<name>/<file>` (default file `acceleration.glsl`; a sketch directory may hold
 * one file per editable function, e.g. `field/fieldUpdate.glsl` or a VFX module file `vfx/pointcloudUpdate.glsl`) and reports external edits.
 * Echo suppression: a change event is reported only if the file content differs from the
 * last content the listeners know (`lastKnown`): the last one reported, written by this service,
 * or loaded while nobody watched the file.
 */
export type SketchFiles = {
  readonly lastKnown: Map<string, string>;
  readonly watchers: Map<string, WatchEntry>;
  readonly writeQueue: Map<string, Promise<void>>;
  /** G3-8: own writes started per file (a check compares it before and after its read). */
  readonly writes: Map<string, number>;
  /** G5P3a: told of every own write once it is on disk (folder-watch.ts). */
  readonly written: Set<(name: string, file: string, text: string) => void>;
  /**
   * G5P3a: told when an OS watch was opened or closed. On macOS all of them share one event stream
   * that is started again each time, and what happens meanwhile is lost (folder-watch.ts looks again).
   */
  readonly rewatched: Set<() => void>;
  tmpSeq: number;
  readonly root: string;
  readonly debounceMs: number;
};

export function createSketchFiles(root: string, debounceMs = 100): SketchFiles {
  const self: SketchFiles = {
    lastKnown: new Map<string, string>(),
    watchers: new Map<string, WatchEntry>(),
    writeQueue: new Map<string, Promise<void>>(),
    writes: new Map<string, number>(),
    written: new Set(),
    rewatched: new Set(),
    tmpSeq: 0,
    root,
    debounceMs,
  };
  return self;
}

function dirSketchFiles(self: SketchFiles, name: string): string {
  if (!NAME_RE.test(name)) throw new Error(`invalid sketch name: ${name}`);
  return projectPath(self.root, name);
}

function fileSketchFiles(self: SketchFiles, name: string, file: string): string {
  if (file !== SKETCH_FILE && !SKETCH_FILE_RE.test(file))
    throw new Error(`invalid sketch file: ${file}`);
  dirSketchFiles(self, name); // validates the name
  return projectPath(self.root, name, file);
}

/** Bookkeeping key: the plain name for the default file (as before T309), else `name/file`. */
function keySketchFiles(self: SketchFiles, name: string, file: string): string {
  fileSketchFiles(self, name, file); // validates
  return file === SKETCH_FILE ? name : `${name}/${file}`;
}

/**
 * Load a sketch file. The default sketch is created with the template default when missing; any
 * other file is created from `fallback` when given (the renderer knows the function's default
 * text), else the ENOENT error is thrown.
 *
 * RX1: a load of a watched file that finds an unreported text does not record it (the check of the
 * edit would then find nothing new and the other listeners would never hear of it): it asks for a
 * check, which reports the text to every listener, or finds it is an own write.
 */
export async function loadSketchFiles(
  self: SketchFiles,
  name: string,
  file: string = SKETCH_FILE,
  fallback?: string,
): Promise<string> {
  const key = keySketchFiles(self, name, file);
  let text: string;
  try {
    text = await readCapped(self.root, fileSketchFiles(self, name, file), file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    if (name === 'default' && file === SKETCH_FILE) text = DEFAULT_ACCELERATION;
    else if (fallback !== undefined) text = fallback;
    else throw e;
    await saveSketchFiles(self, name, text, file); // an own write
    return text;
  }
  const entry = self.watchers.get(key);
  if (!entry || !self.lastKnown.has(key)) self.lastKnown.set(key, text);
  else if (self.lastKnown.get(key) !== text && !entry.timer)
    scheduleCheckSketchFiles(self, entry, name, file);
  return text;
}

/**
 * G1c: the file names of sketch folder `name` a sketch file may have (`<n>.glsl`, `.cube`,
 * `.vfx.json`, `.material.json`, `.post.json`), sorted; [] when the folder does not exist.
 */
export async function listSketchFiles(self: SketchFiles, name: string): Promise<string[]> {
  const dir = dirSketchFiles(self, name);
  let names: string[];
  try {
    await assertRealInside(self.root, dir);
    names = await readdir(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
  return names.filter((f) => SKETCH_FILE_RE.test(f)).sort();
}

/** Writes to the same file are serialized so concurrent saves cannot interleave. */
export function saveSketchFiles(
  self: SketchFiles,
  name: string,
  text: string,
  file: string = SKETCH_FILE,
): Promise<void> {
  return enqueueWrite(self, name, file, text, async () => {
    await writeAtomicSketchFiles(self, name, file, text);
  });
}

/**
 * G5P4: write `text` only if the file still is `expected` (its whole text; null = there must be no
 * such file). Else nothing is written and the answer has the text the file has now. The comparison
 * runs in the file's write queue, right before the atomic rename; a new file is linked into place,
 * so one that appeared meanwhile is never overwritten.
 */
export async function replaceSketchFiles(
  self: SketchFiles,
  name: string,
  file: string,
  text: string,
  expected: string | null,
): Promise<SketchReplaceResult> {
  let current: string | null = null;
  const read = () =>
    readCapped(self.root, fileSketchFiles(self, name, file), file).catch(
      (e: NodeJS.ErrnoException) => {
        if (e.code === 'ENOENT') return null;
        throw e;
      },
    );
  const written = await enqueueWrite(self, name, file, text, async () => {
    current = await read();
    if (current !== expected) return false;
    if (await writeAtomicSketchFiles(self, name, file, text, expected === null)) return true;
    current = await read();
    return false;
  });
  if (written) return { ok: true };
  // the check of the outside edit may have been skipped while this call was in the queue
  const entry = self.watchers.get(keySketchFiles(self, name, file));
  if (entry) scheduleCheckSketchFiles(self, entry, name, file);
  return { ok: false, current };
}

/** Run `write` after the file's earlier writes; one that answers false wrote nothing. */
function enqueueWrite<R extends boolean | void>(
  self: SketchFiles,
  name: string,
  file: string,
  text: string,
  write: () => Promise<R>,
): Promise<R> {
  let key: string;
  try {
    key = keySketchFiles(self, name, file);
  } catch (e) {
    return Promise.reject(e instanceof Error ? e : new Error(String(e)));
  }
  self.writes.set(key, (self.writes.get(key) ?? 0) + 1);
  const prev = self.writeQueue.get(key) ?? Promise.resolve();
  const run = prev
    .catch(() => undefined)
    .then(async () => {
      const done = await write();
      if (done === false) return done;
      // Only after the rename: the watcher echo of this write is then recognised.
      self.lastKnown.set(key, text);
      for (const f of self.written) f(name, file, text);
      return done;
    });
  const queued = run.then(() => undefined);
  self.writeQueue.set(key, queued);
  void queued.then(
    () => clearQueueSketchFiles(self, key, queued),
    () => clearQueueSketchFiles(self, key, queued),
  );
  return run;
}

function clearQueueSketchFiles(self: SketchFiles, key: string, run: Promise<void>): void {
  if (self.writeQueue.get(key) === run) self.writeQueue.delete(key);
}

/** `exclusive`: only as a new file; false = there is one already. */
async function writeAtomicSketchFiles(
  self: SketchFiles,
  name: string,
  file: string,
  text: string,
  exclusive = false,
): Promise<boolean> {
  const dir = dirSketchFiles(self, name);
  await assertRealInside(self.root, dir); // RV01: before mkdir follows a linked parent
  await mkdir(dir, { recursive: true });
  const target = fileSketchFiles(self, name, file);
  await assertRealInside(self.root, target);
  const tmp = `${target}.${process.pid}.${++self.tmpSeq}.tmp`;
  try {
    await writeFile(tmp, text, 'utf8');
    if (exclusive) {
      await link(tmp, target); // fails when `target` exists
      await rm(tmp, { force: true });
    } else await rename(tmp, target);
    return true;
  } catch (e) {
    await rm(tmp, { force: true });
    if (exclusive && (e as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw e;
  }
}

/** Check the file once `debounceMs` passed without another call. */
function scheduleCheckSketchFiles(
  self: SketchFiles,
  entry: WatchEntry,
  name: string,
  file: string,
): void {
  clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    entry.timer = undefined;
    void checkSketchFiles(self, name, file);
  }, self.debounceMs);
}

/**
 * Watch a sketch file's directory (survives editors that save via rename). One OS watcher per
 * file; every listener is notified. Returns a disposer that removes only this listener. RX1: a new
 * watcher starts with a check, for an edit made after the load and before the watcher ran.
 */
export async function watchSketchFiles(
  self: SketchFiles,
  name: string,
  onChange: (change: SketchChange) => void,
  file: string = SKETCH_FILE,
): Promise<() => void> {
  const dir = dirSketchFiles(self, name);
  const key = keySketchFiles(self, name, file);
  await mkdir(dir, { recursive: true });
  let entry = self.watchers.get(key);
  if (!entry) {
    const created: WatchEntry = {
      listeners: new Set(),
      watcher: watch(dir, (_event, filename) => {
        if (filename && filename !== file) return;
        scheduleCheckSketchFiles(self, created, name, file);
      }),
    };
    self.watchers.set(key, created);
    for (const f of self.rewatched) f();
    if (self.lastKnown.has(key)) scheduleCheckSketchFiles(self, created, name, file);
    entry = created;
  }
  entry.listeners.add(onChange);
  return () => {
    const cur = self.watchers.get(key);
    if (!cur) return;
    cur.listeners.delete(onChange);
    if (cur.listeners.size === 0) unwatchSketchFiles(self, key);
  };
}

/**
 * A watcher event's check: report the file when its text differs from lastKnown. G3-8: skipped while
 * an own write of the file is queued or running, or when one started during the read: the read may
 * land between the rename and the write's lastKnown update and see the own text as foreign (an
 * effect file then got a "Changed outside the app" undo step). An outside edit that lands while an
 * own write is in flight is not reported (the own write wins); the next watcher event checks again.
 */
export async function checkSketchFiles(
  self: SketchFiles,
  name: string,
  file: string,
): Promise<void> {
  const key = keySketchFiles(self, name, file);
  const writing = () => self.writeQueue.has(key);
  if (writing()) return;
  const writes = self.writes.get(key) ?? 0;
  let text: string;
  try {
    text = await readCapped(self.root, fileSketchFiles(self, name, file), file);
  } catch {
    return; // mid-rename or deleted (or grown past the read cap: not pushed to the editor): wait for the next event
  }
  if (writing() || (self.writes.get(key) ?? 0) !== writes) return;
  if (self.lastKnown.get(key) === text) return;
  self.lastKnown.set(key, text);
  const change: SketchChange = file === SKETCH_FILE ? { name, text } : { name, file, text };
  for (const l of [...(self.watchers.get(key)?.listeners ?? [])]) l(change);
}

function unwatchSketchFiles(self: SketchFiles, key: string): void {
  const entry = self.watchers.get(key);
  if (!entry) return;
  clearTimeout(entry.timer);
  entry.watcher.close();
  self.watchers.delete(key);
  for (const f of self.rewatched) f();
}

export function disposeSketchFiles(self: SketchFiles): void {
  for (const name of [...self.watchers.keys()]) unwatchSketchFiles(self, name);
}
