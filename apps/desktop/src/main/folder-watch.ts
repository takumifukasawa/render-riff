/**
 * G5P3a: one watch per project folder and renderer window that reports added, changed and deleted
 * files by name, however many files the folder has (`materials/`, `post/`). The per-file watch of
 * sketch-files.ts stays for the other folders.
 *
 * `fs.watch` only says "look again": macOS merges, renames and drops events, so every event starts
 * one debounced scan (listing + texts) that is compared with what the listener knows.
 * - An atomic save (temp file + rename) is one `changed`: the scan sees the text only.
 * - A deletion is reported by the second scan in a row that misses the file, so an editor that moves
 *   the old file away before it writes the new one makes no `removed` + `added`.
 * - A rename is a file that went and one that came in the same scan: the new one is held back until
 *   the old one's `removed`, and both are reported together (never both files at once, G5R).
 * - Opening or closing any OS watch can lose events on macOS, so that starts a scan as well.
 * - The app's own saves (`saveSketchFiles`) are taken over without a report.
 * - The project folder is watched too: that is how a folder that does not exist yet, or one that is
 *   deleted and made again, is noticed. The folder is never created here.
 * - A `.glsl` / `.json` file whose name is not allowed is not reported; its name is (`onMisnamed`).
 * - A file that cannot be read (over the size cap, a link out of the project) is not reported; one
 *   that was known keeps its last text.
 * Plain data + functions.
 */
import { watch, type FSWatcher } from 'node:fs';
import { mkdir, readdir, stat } from 'node:fs/promises';
import { isFolderFile, isMisnamedFile, isWatchedFolder } from '../shared/folder-files';
import type { FolderChange, FolderFile, WatchedFolder } from '../shared/preload-api';
import { assertRealInside, projectPath } from './project-root';
import { readCapped, SKETCH_FILE, type SketchFiles } from './sketch-files';

/**
 * Most files of one folder that are followed (a bound on memory, far above what a scene uses:
 * `materials/` 17 + 17, `post/` 34). Files over it are named once in the log and not reported.
 */
export const MAX_FOLDER_FILES = 256;
/** A folder that never stops changing is still scanned this often (ms). */
const MAX_WAIT_MS = 1000;

export function assertWatchedFolder(v: unknown): asserts v is WatchedFolder {
  if (!isWatchedFolder(v)) throw new Error('this folder cannot be watched');
}

export type FolderWatch = {
  readonly files: SketchFiles;
  readonly folder: WatchedFolder;
  readonly onChange: (change: FolderChange) => void;
  readonly onMisnamed: (files: string[]) => void;
  /** The files that are not reported because of their name (sorted). */
  misnamed: string[];
  /** What the listener knows: file name -> text. */
  readonly known: Map<string, string>;
  /** Known files the last scan did not find. */
  readonly missing: Set<string>;
  /** New files held back once, for the files missing since the same scan. */
  readonly held: Set<string>;
  rootWatcher: FSWatcher | null;
  watcher: FSWatcher | null;
  /** The folder `watcher` runs on (a folder made again under the same name is another one). */
  watched: string;
  timer: NodeJS.Timeout | undefined;
  /** When the oldest event the pending scan is for came. */
  since: number | null;
  /** The scans, one after the other. */
  run: Promise<void>;
  /** The first scan ended (it fills `known` without a report). */
  listed: boolean;
  capWarned: boolean;
  disposed: boolean;
  readonly onRewatched: () => void;
  readonly onWritten: (name: string, file: string, text: string) => void;
};

export function createFolderWatch(
  files: SketchFiles,
  folder: WatchedFolder,
  onChange: (change: FolderChange) => void,
  onMisnamed: (files: string[]) => void = () => {},
): FolderWatch {
  const self: FolderWatch = {
    files,
    folder,
    onChange,
    onMisnamed,
    misnamed: [],
    known: new Map(),
    missing: new Set(),
    held: new Set(),
    rootWatcher: null,
    watcher: null,
    watched: '',
    timer: undefined,
    since: null,
    run: Promise.resolve(),
    listed: false,
    capWarned: false,
    disposed: false,
    onRewatched: () => {
      if (self.listed) schedule(self);
    },
    onWritten: (name, file, text) => {
      if (name !== folder || !isFolderFile(folder, file)) return;
      self.known.set(file, text);
      self.missing.delete(file);
    },
  };
  files.written.add(self.onWritten);
  files.rewatched.add(self.onRewatched);
  return self;
}

/**
 * Scan now and return the files the folder has. Every later difference goes to `onChange`; the
 * differences this scan finds went there before it returns (none on the first call). `take` runs in
 * the same tick as the answer is made, so nothing can be reported between the two.
 */
export function listFolderWatch<T>(
  self: FolderWatch,
  take: (files: FolderFile[]) => T,
): Promise<T> {
  return enqueue(self, async () => {
    await scan(self);
    if (self.disposed) throw new Error(`the watch of ${self.folder}/ was closed`);
    if (!self.listed) {
      self.listed = true;
      schedule(self); // an edit made while the OS watch started
    }
    return take(
      [...self.known]
        .map(([file, text]) => ({ file, text }))
        .sort((a, b) => byName(a.file, b.file)),
    );
  });
}

export function disposeFolderWatch(self: FolderWatch): void {
  self.disposed = true;
  clearTimeout(self.timer);
  self.rootWatcher?.close();
  self.rootWatcher = null;
  detach(self);
  self.files.written.delete(self.onWritten);
  self.files.rewatched.delete(self.onRewatched);
  tellRewatched(self);
}

const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function enqueue<T>(self: FolderWatch, job: () => Promise<T>): Promise<T> {
  const next = self.run.then(job);
  self.run = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function schedule(self: FolderWatch): void {
  if (self.disposed) return;
  const now = Date.now();
  self.since ??= now;
  clearTimeout(self.timer);
  const wait = Math.max(0, Math.min(self.files.debounceMs, self.since + MAX_WAIT_MS - now));
  self.timer = setTimeout(() => {
    self.since = null;
    enqueue(self, () => scan(self)).catch((e: unknown) =>
      console.warn(`[folder-watch] cannot read ${self.folder}/: ${String(e)}`),
    );
  }, wait);
}

/** An OS watch was opened or closed: every folder is looked at once more (`SketchFiles.rewatched`). */
function tellRewatched(self: FolderWatch): void {
  for (const f of self.files.rewatched) f();
}

function detach(self: FolderWatch): void {
  self.watcher?.close();
  self.watcher = null;
  self.watched = '';
}

/** Watch the project folder (once) and the folder itself, when it exists. Its path, or null. */
async function attach(self: FolderWatch): Promise<string | null> {
  const { root } = self.files;
  if (!self.rootWatcher) {
    await mkdir(root, { recursive: true });
    if (self.disposed) return null;
    const rootWatcher = watch(root, (_event, name) => {
      if (!name || name === self.folder) schedule(self);
    });
    rootWatcher.on('error', () => {
      rootWatcher.close();
      if (self.rootWatcher === rootWatcher) self.rootWatcher = null;
      schedule(self);
    });
    self.rootWatcher = rootWatcher;
    tellRewatched(self);
  }
  const dir = projectPath(root, self.folder);
  const st = await stat(dir).catch(ignoreAbsent);
  if (!st?.isDirectory() || !(await isInside(root, dir))) {
    detach(self);
    return null;
  }
  const id = `${st.dev}:${st.ino}:${st.birthtimeMs}`;
  if (self.disposed || (self.watcher && self.watched === id)) return dir;
  detach(self);
  const watcher = watch(dir, () => schedule(self));
  watcher.on('error', () => {
    // Windows: the folder was deleted
    if (self.watcher === watcher) detach(self);
    schedule(self);
  });
  self.watcher = watcher;
  self.watched = id;
  tellRewatched(self);
  return dir;
}

function ignoreAbsent(e: NodeJS.ErrnoException): null {
  if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
  throw e;
}

const isInside = (root: string, path: string): Promise<boolean> =>
  assertRealInside(root, path).then(
    () => true,
    () => false,
  );

type Names = { names: string[]; misnamed: string[] };

/** The file names in the folder, the known ones first when there are too many; the misnamed ones. */
async function listNames(self: FolderWatch): Promise<Names> {
  const dir = await attach(self);
  if (dir === null) return { names: [], misnamed: [] };
  const entries = (await readdir(dir, { withFileTypes: true }).catch(ignoreAbsent)) ?? [];
  const all = entries
    .filter((e) => e.isFile() || e.isSymbolicLink())
    .map((e) => e.name)
    .sort(byName);
  const names = all.filter((n) => isFolderFile(self.folder, n));
  const misnamed = all.filter((n) => isMisnamedFile(self.folder, n)).slice(0, MAX_FOLDER_FILES);
  if (names.length <= MAX_FOLDER_FILES) return { names, misnamed };
  const kept = [
    ...names.filter((n) => self.known.has(n)),
    ...names.filter((n) => !self.known.has(n)),
  ];
  if (!self.capWarned)
    console.warn(
      `[folder-watch] ${self.folder}/ has more than ${MAX_FOLDER_FILES} files; not followed: ${kept.slice(MAX_FOLDER_FILES).join(', ')}`,
    );
  self.capWarned = true;
  return { names: kept.slice(0, MAX_FOLDER_FILES), misnamed };
}

/** The key sketch-files.ts keeps its writes under. */
const writeKey = (folder: string, file: string) =>
  file === SKETCH_FILE ? folder : `${folder}/${file}`;

async function scan(self: FolderWatch): Promise<void> {
  if (self.disposed) return;
  const { files, folder, known, missing } = self;
  const writesBefore = new Map(files.writes);
  const writingBefore = new Set(files.writeQueue.keys());
  // an own write that is queued, runs or ran during this scan: what was read may be either text
  const busy = (file: string) => {
    const key = writeKey(folder, file);
    return (
      writingBefore.has(key) ||
      files.writeQueue.has(key) ||
      files.writes.get(key) !== writesBefore.get(key)
    );
  };
  const { names, misnamed } = await listNames(self);
  const texts = await Promise.all(
    names.map((file) =>
      readCapped(files.root, projectPath(files.root, folder, file), file).catch(() => null),
    ),
  );
  if (self.disposed) return;

  let again = false;
  let went = false;
  const changes: FolderChange[] = [];
  const present = new Set(names);
  for (const file of [...known.keys()].sort(byName)) {
    if (present.has(file)) missing.delete(file);
    else if (busy(file) || !missing.has(file)) {
      if (!busy(file)) {
        missing.add(file);
        went = true;
      }
      again = true;
    } else {
      missing.delete(file);
      known.delete(file);
      changes.push({ folder, file, kind: 'removed' });
    }
  }
  names.forEach((file, i) => {
    if (busy(file)) {
      again = true;
      return;
    }
    const text = texts[i];
    if (text == null || known.get(file) === text) return;
    if (went && !known.has(file) && !self.held.has(file)) {
      self.held.add(file);
      again = true;
      return;
    }
    self.held.delete(file);
    changes.push({ folder, file, kind: known.has(file) ? 'changed' : 'added', text });
    known.set(file, text);
  });
  for (const file of self.held) if (!present.has(file)) self.held.delete(file);
  if (again) schedule(self);
  if (self.listed) for (const c of changes) self.onChange(c);
  if (misnamed.join('/') === self.misnamed.join('/')) return;
  self.misnamed = misnamed;
  if (self.listed) self.onMisnamed(misnamed);
}
