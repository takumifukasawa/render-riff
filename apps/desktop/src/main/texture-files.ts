/**
 * M4T (plan f4-m4-materials.md V10): the images of the project's `textures/` folder: the listing, the
 * read (bytes, not the 256 KB text path of sketch-files.ts) and the watch. Plain Node (no Electron);
 * the IPC is texture-ipc.ts.
 *
 * An image program writes a large file in parts. A file counts as written once its size and time
 * stayed the same over `SETTLE_MS`: until then the listing keeps what it said before, and a read
 * waits. What an event is about is not looked at: every one starts a scan (macOS merges and drops
 * them), and so does the opening or closing of any OS watch (`SketchFiles.rewatched`).
 * Plain data + functions.
 */
import { watch, type FSWatcher } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { isTextureFile, TEXTURES_DIR } from '@render-riff/scene';
import {
  MAX_TEXTURE_BYTES,
  MAX_TEXTURE_FILES,
  type TextureFileEntry,
  type TextureRead,
  type TextureSnapshot,
} from '../shared/texture-files';
import { assertRealInside, projectPath } from './project-root';

/** How long a file must have been left alone. */
export const SETTLE_MS = 300;
/** A read gives up on a file that is still being written after this many looks. */
const READ_LOOKS = 40;

export function assertTextureFile(v: unknown): asserts v is string {
  if (!isTextureFile(v)) throw new Error(`invalid texture file: ${String(v)}`);
}

type Stamp = Pick<TextureFileEntry, 'bytes' | 'mtimeMs'>;
const sameStamp = (a: Stamp | undefined, b: Stamp | undefined) =>
  a?.bytes === b?.bytes && a?.mtimeMs === b?.mtimeMs;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Size and time of `textures/<file>`; throws when it is no file inside the project. */
async function stampOf(root: string, file: string): Promise<Stamp> {
  const path = projectPath(root, TEXTURES_DIR, file);
  await assertRealInside(root, path);
  const st = await stat(path);
  if (!st.isFile()) throw new Error(`${TEXTURES_DIR}/${file} is not a file`);
  return { bytes: st.size, mtimeMs: st.mtimeMs };
}

/** The bytes of `textures/<file>`, once nobody writes it any more. */
export async function readTextureFile(
  root: string,
  file: string,
  settleMs = SETTLE_MS,
): Promise<TextureRead> {
  assertTextureFile(file);
  let was = await stampOf(root, file);
  let settled = Date.now() - was.mtimeMs > settleMs;
  for (let look = 0; look < READ_LOOKS; look++) {
    if (!settled) {
      await sleep(settleMs);
      const now = await stampOf(root, file);
      settled = sameStamp(was, now);
      was = now;
      if (!settled) continue;
    }
    if (was.bytes > MAX_TEXTURE_BYTES)
      throw new Error(`too large (${was.bytes} bytes, limit ${MAX_TEXTURE_BYTES} bytes)`);
    const data = await readBytes(projectPath(root, TEXTURES_DIR, file), was.bytes);
    const now = await stampOf(root, file);
    if (data && sameStamp(was, now)) return { ...was, data };
    was = now;
    settled = false;
  }
  throw new Error('it is still being written');
}

/** Exactly `size` bytes (never more, however the file grows); null when it has fewer. */
async function readBytes(path: string, size: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const data = new Uint8Array(size);
  const f = await open(path, 'r');
  try {
    let at = 0;
    while (at < size) {
      const { bytesRead } = await f.read(data, at, size - at, at);
      if (bytesRead === 0) return null;
      at += bytesRead;
    }
    return data;
  } finally {
    await f.close();
  }
}

export type TextureWatch = {
  readonly root: string;
  readonly onChange: (s: TextureSnapshot) => void;
  /** An OS watch was opened or closed here: the other watches look again. */
  readonly onRewatched: () => void;
  readonly settleMs: number;
  snapshot: TextureSnapshot;
  /** The stamps of the last scan and when each was first seen. */
  readonly seen: Map<string, Stamp & { since: number }>;
  rootWatcher: FSWatcher | null;
  watcher: FSWatcher | null;
  /** The folder `watcher` runs on (one made again under the same name is another). */
  watched: string;
  timer: NodeJS.Timeout | undefined;
  /** The scans, one after the other. */
  run: Promise<void>;
  disposed: boolean;
};

export function createTextureWatch(
  root: string,
  onChange: (s: TextureSnapshot) => void,
  onRewatched: () => void = () => {},
  settleMs = SETTLE_MS,
): TextureWatch {
  return {
    ...{ root, onChange, onRewatched, settleMs },
    snapshot: { seq: 0, files: [], truncated: false },
    seen: new Map(),
    rootWatcher: null,
    watcher: null,
    watched: '',
    timer: undefined,
    run: Promise.resolve(),
    disposed: false,
  };
}

/** Scan now. Resolves with the newest snapshot; a change went to `onChange` before. */
export function lookAtTextures(self: TextureWatch): Promise<TextureSnapshot> {
  const next = self.run.then(() => scan(self));
  self.run = next.catch(() => {});
  return next.then(() => self.snapshot);
}

/** Look again soon. An earlier look that is due is kept: a folder that never rests is still read. */
export function scheduleTextures(self: TextureWatch): void {
  if (self.disposed || self.timer) return;
  self.timer = setTimeout(() => {
    self.timer = undefined;
    lookAtTextures(self).catch((e: unknown) =>
      console.warn(`[textures] cannot read ${TEXTURES_DIR}/: ${String(e)}`),
    );
  }, self.settleMs);
}

export function disposeTextureWatch(self: TextureWatch): void {
  self.disposed = true;
  clearTimeout(self.timer);
  self.rootWatcher?.close();
  self.rootWatcher = null;
  detach(self);
}

function detach(self: TextureWatch): void {
  self.watcher?.close();
  self.watcher = null;
  self.watched = '';
}

function openWatch(
  self: TextureWatch,
  dir: string,
  mine: (name: string | null) => boolean,
  closed: (w: FSWatcher) => void,
): FSWatcher | null {
  try {
    const w = watch(dir, (_event, name) => {
      if (mine(name)) scheduleTextures(self);
    });
    w.on('error', () => {
      // Windows: the folder was deleted
      w.close();
      closed(w);
      scheduleTextures(self);
    });
    self.onRewatched();
    return w;
  } catch {
    scheduleTextures(self);
    return null;
  }
}

/** Watch the project folder and `textures/` in it, when it exists. Its path, or null. */
async function attach(self: TextureWatch): Promise<string | null> {
  self.rootWatcher ??= openWatch(
    self,
    self.root,
    (name) => !name || name === TEXTURES_DIR,
    (w) => {
      if (self.rootWatcher === w) self.rootWatcher = null;
    },
  );
  const dir = projectPath(self.root, TEXTURES_DIR);
  const st = await stat(dir).catch(() => null);
  const inside = st?.isDirectory()
    ? await assertRealInside(self.root, dir).then(
        () => true,
        () => false,
      )
    : false;
  if (self.disposed) return null;
  if (!st || !inside) {
    detach(self);
    return null;
  }
  const id = `${st.dev}:${st.ino}:${st.birthtimeMs}`;
  if (self.watcher && self.watched === id) return dir;
  detach(self);
  self.watched = id;
  self.watcher = openWatch(
    self,
    dir,
    () => true,
    (w) => {
      if (self.watcher === w) detach(self);
    },
  );
  return dir;
}

async function scan(self: TextureWatch): Promise<void> {
  if (self.disposed) return;
  const dir = await attach(self);
  const all = dir === null ? [] : await readdir(dir).catch(() => [] as string[]);
  const names = all.filter(isTextureFile).sort();
  const stamps = await Promise.all(
    names
      .slice(0, MAX_TEXTURE_FILES)
      .map(async (file) => ({ file, stamp: await stampOf(self.root, file).catch(() => null) })),
  );
  if (self.disposed) return;
  const now = Date.now();
  const before = new Map(self.snapshot.files.map((f) => [f.file, f]));
  const seen = new Map(self.seen);
  self.seen.clear();
  const files: TextureFileEntry[] = [];
  let again = false;
  for (const { file, stamp } of stamps) {
    if (!stamp) continue;
    const last = seen.get(file);
    const since = last && sameStamp(last, stamp) ? last.since : now;
    self.seen.set(file, { ...stamp, since });
    const said = before.get(file);
    if (
      sameStamp(said, stamp) ||
      now - stamp.mtimeMs > self.settleMs ||
      now - since >= self.settleMs
    ) {
      files.push({ file, ...stamp });
      continue;
    }
    again = true;
    if (said) files.push(said);
  }
  if (again) scheduleTextures(self);
  const truncated = names.length > MAX_TEXTURE_FILES;
  const same =
    self.snapshot.seq > 0 &&
    truncated === self.snapshot.truncated &&
    files.length === before.size &&
    files.every((f) => sameStamp(before.get(f.file), f));
  if (same) return;
  self.snapshot = { seq: self.snapshot.seq + 1, files, truncated };
  self.onChange(self.snapshot);
}
