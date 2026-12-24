/**
 * PNG for the external API's `capture` (AI04, decision 0021 C): encode an RGBA8 frame (truecolour
 * + alpha, 8 bit, filter 0 on every row, one zlib IDAT) and the folder the PNGs go to
 * (`<os temp>/render-riff/captures/`, outside the project: no watcher / git noise), capped at a
 * number of files (the oldest are removed). Plain Node, no Electron.
 */
import { chmodSync, lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { CAPTURE_KEEP } from '../../shared/api/methods-capture';
import { pidAlive } from 'app-mcp-bridge/host';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

let crcTable: Uint32Array | null = null;

function crc32(bufs: readonly Uint8Array[]): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (const b of bufs)
    for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32([head.subarray(4), data]), 0);
  return Buffer.concat([head, data, crc]);
}

/** A PNG of `rgba` (width x height x 4 bytes, top row first). Throws on a size mismatch. */
export function encodePng(rgba: Uint8Array, width: number, height: number): Buffer {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1)
    throw new Error(`bad PNG size ${width}x${height}`);
  const stride = width * 4;
  if (rgba.length !== stride * height)
    throw new Error(`PNG data is ${rgba.length} bytes, expected ${stride * height}`);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: truecolour + alpha
  // compression 0, filter method 0, no interlace
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter type None
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 6 })),
    chunk('IEND', new Uint8Array(0)),
  ]);
}

/** Width / height from a PNG's IHDR (null: not a PNG). */
export function pngSize(png: Uint8Array): { width: number; height: number } | null {
  if (png.length < 24 || !SIGNATURE.equals(Buffer.from(png.subarray(0, 8)))) return null;
  const b = Buffer.from(png.buffer, png.byteOffset, png.byteLength);
  if (b.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}

/** `<os temp>/render-riff/captures` (Windows: `%TEMP%\render-riff\captures`). */
export function captureDir(tmp: string = tmpdir()): string {
  return join(tmp, 'render-riff', 'captures');
}

export type CaptureStore = {
  readonly dir: string;
  readonly keep: number;
  /** The writing instance: its files carry the pid, so instances sharing the folder do not share the cap. */
  readonly pid: number;
  /** Disambiguates files written in the same millisecond. */
  counter: number;
  readonly now: () => number;
  /** Whether a pid is a running process (files of dead instances are removed). */
  readonly alive: (pid: number) => boolean;
};

export function createCaptureStore(
  o: {
    dir?: string;
    keep?: number;
    now?: () => number;
    pid?: number;
    alive?: (pid: number) => boolean;
  } = {},
): CaptureStore {
  return {
    dir: o.dir ?? captureDir(),
    keep: Math.max(1, o.keep ?? CAPTURE_KEEP),
    pid: o.pid ?? process.pid,
    counter: 0,
    now: o.now ?? Date.now,
    alive: o.alive ?? pidAlive,
  };
}

const NAME = /^capture-(\d+)-\d{13}-\d{4}-[a-z]+\.png$/;

/**
 * The folder, private to this user: created 0700, and (POSIX) refused when it is a symlink or
 * someone else's (a shared `/tmp` on Linux: another user could pre-create it and read the shots).
 */
export function ensureCaptureDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') return;
  const st = lstatSync(dir);
  if (!st.isDirectory() || st.isSymbolicLink())
    throw new Error(`capture folder ${dir} is not a plain directory`);
  if (typeof process.getuid === 'function' && st.uid !== process.getuid())
    throw new Error(`capture folder ${dir} belongs to another user`);
  if ((st.mode & 0o777) !== 0o700) chmodSync(dir, 0o700);
}

/**
 * Write `png` as `capture-<pid>-<ms>-<n>-<target>.png` (per pid, names sort by age), created
 * exclusively (`wx`: never follows a pre-planted symlink, never overwrites) with mode 0600, and
 * remove this instance's oldest captures beyond `keep` plus the files of dead instances. Returns
 * the absolute path. Other files in the folder are left alone.
 */
export function writeCaptureStore(s: CaptureStore, png: Uint8Array, target: string): string {
  ensureCaptureDir(s.dir);
  const ms = String(Math.max(0, Math.floor(s.now()))).padStart(13, '0');
  const tag = target.replace(/[^a-z]/gi, '').toLowerCase() || 'frame';
  let path: string;
  for (let attempt = 0; ; attempt++) {
    s.counter = (s.counter + 1) % 10_000;
    path = join(s.dir, `capture-${s.pid}-${ms}-${String(s.counter).padStart(4, '0')}-${tag}.png`);
    try {
      writeFileSync(path, png, { flag: 'wx', mode: 0o600 });
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || attempt >= 20) throw e;
    }
  }
  const mine: string[] = [];
  for (const f of readdirSync(s.dir)) {
    const m = NAME.exec(f);
    if (!m) continue;
    const owner = Number(m[1]);
    if (owner === s.pid) mine.push(f);
    else if (!s.alive(owner)) rmSync(join(s.dir, f), { force: true });
  }
  mine.sort();
  for (const f of mine.slice(0, Math.max(0, mine.length - s.keep)))
    rmSync(join(s.dir, f), { force: true });
  return path;
}
