/**
 * M4T (plan f4-m4-materials.md T7, V9): the images of `textures/` on the GPU of the output window. One
 * texture per file and colour space, however many materials use it; loaded when something wants it,
 * given back a while after nothing does.
 *
 * - A file that changed is read again (its size and time tell: main/texture-files.ts). One that is gone,
 *   or that is no image any more, keeps the last good texture, with a problem.
 * - Limits: `MAX_TEXTURES` wanted at once and `MAX_TEXTURES_BYTES` in all. What is over is not used: one
 *   diagnostic, whatever their number. The ones that are in never go for a new one.
 * - A new device: everything is loaded again.
 * - A texture nobody uses any more lives on for some frames: one on its way may still read it.
 * Plain data + functions.
 */
import { TEXTURES_DIR, type TextureColorSpace } from '@render-riff/scene';
import type { TextureFilesApi, TextureSnapshot } from '../../../shared/texture-files';
import type { EditorDiagnostic } from '../editor/diagnostics';
import type { TextureImage } from '../stage3/scene/material-textures';
import { backoff } from './file-slots';
import { tooLargeImage } from './image-header';
import { decodeImage, MAX_TEXTURE_SIZE, textureBytes, uploadImage } from './texture-upload';

export const MAX_TEXTURES = 32;
export const MAX_TEXTURES_BYTES = 512 * 1024 * 1024;
/** An unused texture is kept this long (a script that switches materials to and fro). */
const UNUSED_MS = 2000;
/** And at least this many frames, as is one that was replaced. */
const UNUSED_FRAMES = 3;
const PARALLEL_LOADS = 4;

export type TextureWant = { readonly file: string; readonly colorSpace: TextureColorSpace };
export const textureKey = (w: TextureWant): string => `${w.file} ${w.colorSpace}`;

type Entry = TextureWant & {
  readonly key: string;
  image: TextureImage | null;
  /** `idle`: to be loaded; `over`: no room (`MAX_TEXTURES_BYTES`). */
  state: 'idle' | 'loading' | 'ok' | 'missing' | 'failed' | 'over';
  problem: string | null;
  /** The content of the last read, and what the listing said when it began. */
  tried: string;
  listed: string;
  /** `failed`: the read did not work (the file may be fine): again then. */
  retryAt: number | null;
  failures: number;
  /** Bumped by whatever makes a load in flight useless. */
  job: number;
  /** Since when nothing uses it. */
  unused: { at: number; frame: number } | null;
};

export type TextureStoreDeps = {
  api: TextureFilesApi;
  device: () => GPUDevice | null;
  onDiagnostics: (id: string, list: readonly EditorDiagnostic[]) => void;
  now?: () => number;
  /** Tests: no decoder and no GPU. */
  decode?: typeof decodeImage;
  upload?: typeof uploadImage;
};

export type TextureStore = {
  readonly d: TextureStoreDeps;
  readonly entries: Map<string, Entry>;
  /** Drawn now (`holdTextures`). */
  held: ReadonlySet<string>;
  /** Wanted, but over `MAX_TEXTURES`. */
  refused: readonly TextureWant[];
  device: GPUDevice | null;
  /** File -> size and time; null = not told yet. */
  listing: { seq: number; files: Map<string, string>; truncated: boolean } | null;
  asked: boolean;
  retired: { image: TextureImage; frame: number }[];
  frame: number;
  loading: number;
  /** Bytes of the uploads in flight. */
  reserved: number;
  images: number;
  /** Uploads since the start. */
  uploads: number;
  /** Changes when any answer of `textureStatus` may have changed. */
  revision: number;
  /** The files of the over-limit diagnostic, joined. */
  told: string;
  stop: () => void;
  disposed: boolean;
};

export function createTextureStore(d: TextureStoreDeps): TextureStore {
  return {
    d,
    entries: new Map(),
    held: new Set(),
    refused: [],
    device: null,
    listing: null,
    asked: false,
    retired: [],
    ...{ frame: 0, loading: 0, reserved: 0, images: 0, uploads: 0, revision: 0 },
    told: '',
    stop: () => {},
    disposed: false,
  };
}

const nowMs = (self: TextureStore) => (self.d.now ?? Date.now)();
const stampOf = (f: { bytes: number; mtimeMs: number }) => `${f.bytes}:${f.mtimeMs}`;

/** These are wanted now, the first ones first when there are too many. */
export function syncTextures(self: TextureStore, wants: Iterable<TextureWant>): void {
  const wanted = new Map<string, TextureWant>();
  for (const w of wants) wanted.set(textureKey(w), w);
  const known = (key: string) => self.entries.has(key);
  let room = MAX_TEXTURES - [...wanted.keys()].filter(known).length;
  const refused: TextureWant[] = [];
  for (const [key, w] of wanted) {
    const e = self.entries.get(key);
    if (e) e.unused = null;
    else if (room-- > 0) self.entries.set(key, createEntry(w, key));
    else refused.push(w);
  }
  for (const e of self.entries.values())
    if (!wanted.has(e.key)) e.unused ??= { at: nowMs(self), frame: self.frame };
  self.refused = refused;
  if (wanted.size > 0) askForFiles(self);
}

const createEntry = ({ file, colorSpace }: TextureWant, key: string): Entry => ({
  ...{ file, colorSpace, key },
  image: null,
  state: 'idle',
  problem: null,
  tried: '',
  listed: '',
  retryAt: null,
  failures: 0,
  job: 0,
  unused: null,
});

/**
 * `keys` are drawn now, wanted or not (the image that comes after one may never load): they are kept
 * until the next call names them no more.
 */
export function holdTextures(self: TextureStore, keys: Iterable<string>): void {
  const before = self.held;
  self.held = new Set(keys);
  for (const key of before) {
    const e = self.entries.get(key);
    if (e?.unused && !self.held.has(key)) e.unused = { at: nowMs(self), frame: self.frame };
  }
}

function askForFiles(self: TextureStore): void {
  if (self.asked) return;
  self.asked = true;
  self.stop = self.d.api.onSnapshot((s) => takeListing(self, s));
  self.d.api.files().then(
    (s) => takeListing(self, s),
    (e: unknown) => {
      console.warn(`[textures] ${TEXTURES_DIR}/ is not watched: ${String(e)}`);
      // nothing is known to be missing: every file is tried
      takeListing(self, { seq: 0, files: [], truncated: true });
    },
  );
}

function takeListing(self: TextureStore, s: TextureSnapshot): void {
  if (self.disposed || (self.listing && s.seq <= self.listing.seq)) return;
  const files = new Map(s.files.map((f) => [f.file, stampOf(f)]));
  self.listing = { seq: s.seq, files, truncated: s.truncated };
  for (const e of self.entries.values()) if (e.state !== 'loading') followListing(self, e);
}

/** What the listing says of a file that is not being loaded: new content, back, or gone. */
function followListing(self: TextureStore, e: Entry): void {
  const now = self.listing?.files.get(e.file);
  if (now === undefined) {
    if (!self.listing || self.listing.truncated || e.state === 'missing') return;
    settle(self, e, 'missing', e.image ? 'is gone' : 'does not exist');
  } else if (e.state === 'missing' || (now !== e.listed && now !== e.tried)) {
    e.state = 'idle';
    e.failures = 0;
    self.revision++;
  }
}

function settle(self: TextureStore, e: Entry, state: Entry['state'], problem: string | null): void {
  e.state = state;
  e.problem = problem;
  e.retryAt = null;
  self.revision++;
}

/** Frame boundary: follow the device, start loads, give back what is not used. */
export function frameTextures(self: TextureStore): void {
  if (self.disposed || !self.asked) return;
  self.frame++;
  const device = self.d.device();
  if (device !== self.device) newDevice(self, device);
  giveBack(self, false);
  tellOverLimit(self);
  if (!device || !self.listing) return;
  for (const e of self.entries.values()) {
    if (e.retryAt !== null && nowMs(self) >= e.retryAt) {
      e.retryAt = null;
      e.state = 'idle';
    }
    if (e.state !== 'idle' || e.unused) continue;
    if (self.loading >= PARALLEL_LOADS) return;
    if (!self.listing.truncated && !self.listing.files.has(e.file)) followListing(self, e);
    else void load(self, e, device);
  }
}

function newDevice(self: TextureStore, device: GPUDevice | null): void {
  self.device = device;
  for (const { image } of self.retired) image.texture.destroy();
  self.retired = [];
  for (const e of self.entries.values()) {
    e.image?.texture.destroy();
    e.image = null;
    e.job++;
    e.state = 'idle';
  }
  self.revision++;
}

const usedBytes = (self: TextureStore): number => {
  let sum = self.reserved;
  for (const e of self.entries.values()) sum += e.image?.bytes ?? 0;
  for (const r of self.retired) sum += r.image.bytes;
  return sum;
};

/** Drop what nothing uses (`now`: also what is kept for a while only). */
function giveBack(self: TextureStore, now: boolean): void {
  const old = (frame: number) => self.frame - frame >= UNUSED_FRAMES;
  const before = self.entries.size + self.retired.length;
  self.retired = self.retired.filter(({ image, frame }) => {
    if (old(frame)) image.texture.destroy();
    return !old(frame);
  });
  for (const e of self.entries.values()) {
    if (!e.unused || self.held.has(e.key) || !old(e.unused.frame)) continue;
    if (!now && nowMs(self) - e.unused.at < UNUSED_MS) continue;
    e.job++;
    e.image?.texture.destroy();
    self.entries.delete(e.key);
  }
  if (self.entries.size + self.retired.length === before) return;
  retryOver(self);
}

/** There is room again: what found none is tried once more. */
function retryOver(self: TextureStore): void {
  for (const e of self.entries.values()) if (e.state === 'over') e.state = 'idle';
}

/** Electron's words around an error of main's. */
const reasonOf = (e: unknown): string =>
  (e instanceof Error ? e.message : String(e)).replace(
    /^Error invoking remote method '[^']*': (Error: )?/,
    '',
  );

async function load(self: TextureStore, e: Entry, device: GPUDevice): Promise<void> {
  const { d } = self;
  const job = ++e.job;
  const mine = () => !self.disposed && e.job === job;
  e.state = 'loading';
  e.listed = self.listing?.files.get(e.file) ?? '';
  self.loading++;
  try {
    const read = await d.api.read(e.file).catch((err: unknown) => {
      if (!mine()) return null;
      settle(self, e, 'failed', `cannot be read: ${reasonOf(err)}`);
      e.retryAt = nowMs(self) + backoff(e.failures++);
      return null;
    });
    if (!read || !mine()) return;
    e.tried = stampOf(read);
    e.failures = 0;
    const tooLarge = tooLargeImage(read.data);
    if (tooLarge) return settle(self, e, 'failed', tooLarge);
    const image = await (d.decode ?? decodeImage)(read.data).catch(() => null);
    if (!image) {
      if (mine()) settle(self, e, 'failed', 'is not an image that can be read');
      return;
    }
    try {
      if (mine()) await put(self, e, device, image, mine);
    } finally {
      image.source.close();
    }
  } finally {
    self.loading--;
    if (mine() && e.state !== 'loading') followListing(self, e);
  }
}

async function put(
  self: TextureStore,
  e: Entry,
  device: GPUDevice,
  image: Awaited<ReturnType<typeof decodeImage>>,
  mine: () => boolean,
): Promise<void> {
  const { width, height, shrunkFrom } = image;
  const bytes = textureBytes(width, height);
  const fits = () => usedBytes(self) - (e.image?.bytes ?? 0) + bytes <= MAX_TEXTURES_BYTES;
  if (!fits()) giveBack(self, true);
  if (!fits()) return settle(self, e, 'over', null);
  self.reserved += bytes;
  let texture: GPUTexture;
  try {
    texture = await (self.d.upload ?? uploadImage)(device, image, e.colorSpace, `texture ${e.key}`);
  } catch (err) {
    // (this one stays `failed` until its file changes: no loop)
    if (mine()) settle(self, e, 'failed', `does not go to the GPU: ${reasonOf(err)}`);
    retryOver(self);
    return;
  } finally {
    self.reserved -= bytes;
  }
  if (!mine()) {
    texture.destroy();
    retryOver(self);
    return;
  }
  if (e.image) self.retired.push({ image: e.image, frame: self.frame });
  e.image = { id: ++self.images, device, texture, view: texture.createView(), bytes };
  self.uploads++;
  settle(
    self,
    e,
    'ok',
    shrunkFrom &&
      `is ${shrunkFrom[0]} x ${shrunkFrom[1]}, over ${MAX_TEXTURE_SIZE}: it is drawn at ${width} x ${height}`,
  );
}

const overFiles = (self: TextureStore): string[] => [
  ...self.refused.map((w) => w.file),
  ...[...self.entries.values()].filter((e) => e.state === 'over' && !e.unused).map((e) => e.file),
];

/** One diagnostic for all that is over a limit. */
function tellOverLimit(self: TextureStore): void {
  const files = [...new Set(overFiles(self))].sort();
  const key = files.join();
  // (one that is tried again is over still, until it is in)
  const trying = self.loading > 0 || [...self.entries.values()].some((e) => e.state === 'idle');
  if (key === self.told || (key === '' && trying)) return;
  self.told = key;
  const message = `too many textures: ${files.join(', ')} not loaded (limit ${MAX_TEXTURES} images, ${MAX_TEXTURES_BYTES / 1024 / 1024} MB together)`;
  self.d.onDiagnostics(
    TEXTURES_DIR,
    key === '' ? [] : [{ path: `${TEXTURES_DIR}/`, stage: 'Host', message, range: null }],
  );
}

export type TextureStatus = {
  /** The last good one. */
  readonly image: TextureImage | null;
  readonly loading: boolean;
  /** Over a limit (told once for all of them: `tellOverLimit`). */
  readonly over: boolean;
  /** `textures/<file> ...`; null = nothing is wrong. */
  readonly problem: string | null;
};

export function textureStatus(self: TextureStore, w: TextureWant): TextureStatus {
  const e = self.entries.get(textureKey(w));
  if (!e) {
    const over = self.refused.some((r) => textureKey(r) === textureKey(w));
    return { image: null, loading: !over, over, problem: null };
  }
  const { image, state, problem } = e;
  const kept = image && state !== 'ok' ? ': its last version is used' : '';
  return {
    image,
    loading: state === 'idle' || state === 'loading',
    over: state === 'over',
    problem: problem === null ? null : `${TEXTURES_DIR}/${e.file} ${problem}${kept}`,
  };
}

/** For tests and the frame's figures. */
export const statsTextures = (self: TextureStore) => ({
  textures: [...self.entries.values()].map((e) => ({
    key: e.key,
    state: e.state,
    loaded: e.image !== null,
  })),
  uploads: self.uploads,
  bytes: usedBytes(self),
});

export function disposeTextures(self: TextureStore): void {
  self.disposed = true;
  self.stop();
  for (const { image } of self.retired) image.texture.destroy();
  for (const e of self.entries.values()) e.image?.texture.destroy();
  self.retired = [];
  self.entries.clear();
}
