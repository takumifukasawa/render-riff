/**
 * CA2 (decision 0037 §2.1): the project's `audio/` folder. Plain Node (no Electron): the scan, the
 * safe read behind the `rr-audio:` scheme and the copy-in of audio files dropped from the OS. The
 * Electron side (scheme, watcher, IPC) is audio-ipc.ts.
 *
 * Safety: a file is served only when its real path (symlinks resolved) is inside the real
 * `<project>/audio` and that folder is inside the real project folder, so `..`, a symlinked file,
 * a symlinked sub-folder and a symlinked `audio/` all end in 403. The scan skips symlinks, so a
 * link is never listed. The URL names a project-relative `audio/...` path, nothing else.
 */
import { constants } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import {
  AUDIO_DIR,
  AUDIO_SCHEME,
  MAX_AUDIO_BYTES,
  MAX_AUDIO_DEPTH,
  MAX_AUDIO_FILES,
  MAX_AUDIO_IMPORT,
  audioMime,
  hasAudioExtension,
  isAudioPath,
  type AudioFileEntry,
  type AudioImportResult,
  type AudioSnapshot,
} from '../shared/audio-files';
import { nameProblem, uniqueName } from '../shared/project-files';
import { assertRealInside, projectPath } from './project-root';

const byFile = (a: AudioFileEntry, b: AudioFileEntry): number =>
  a.file < b.file ? -1 : a.file > b.file ? 1 : 0;

/** Lists `<root>/audio/**` (audio extensions only, no symlinks, no dot-files), sorted by path. */
export async function scanAudio(root: string): Promise<Omit<AudioSnapshot, 'seq'>> {
  const files: AudioFileEntry[] = [];
  let truncated = false;
  const walk = async (rel: string, depth: number): Promise<void> => {
    const dir = projectPath(root, ...rel.split('/'));
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return; // no audio folder (or it vanished): nothing to list
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (e.name.startsWith('.') || e.isSymbolicLink()) continue;
      const path = `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (depth >= MAX_AUDIO_DEPTH) truncated = true;
        else await walk(path, depth + 1);
      } else if (e.isFile() && hasAudioExtension(e.name)) {
        if (files.length >= MAX_AUDIO_FILES) {
          truncated = true;
          continue;
        }
        const s = await stat(join(dir, e.name)).catch(() => null);
        if (s) files.push({ file: path, name: e.name, bytes: s.size, mtimeMs: s.mtimeMs });
      }
    }
  };
  await walk(AUDIO_DIR, 0);
  files.sort(byFile);
  return { files, truncated };
}

/** True when a `fs.watch` event on `audio/` can change the listing (audio files, folders). */
export function isAudioWatchEvent(filename: string | null): boolean {
  if (filename === null) return true;
  const base = filename.split(/[\\/]/).pop() ?? '';
  if (base === '' || base.startsWith('.')) return false;
  return !base.includes('.') || hasAudioExtension(base);
}

export type AudioUrl = { ok: true; file: string } | { ok: false; why: string };

/** `rr-audio://project/audio/<path>[?v=..]` -> the project-relative `audio/<path>`. */
export function parseAudioUrl(url: string): AudioUrl {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { ok: false, why: 'url' };
  }
  if (u.protocol !== `${AUDIO_SCHEME}:` || u.hostname !== 'project')
    return { ok: false, why: 'host' };
  let file: string;
  try {
    file = decodeURIComponent(u.pathname).replace(/^\/+/, '');
  } catch {
    return { ok: false, why: 'url' };
  }
  return isAudioPath(file) ? { ok: true, file } : { ok: false, why: 'path' };
}

export type AudioRead =
  | { ok: true; abs: string; bytes: number }
  | { ok: false; status: 400 | 403 | 404 | 413; reason: string };

const inside = (base: string, p: string): boolean => {
  const rel = relative(base, p);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) && !rel.startsWith(sep);
};

/** The real file of project-relative `file` when it is a regular audio file inside `audio/`. */
export async function readAudioFile(root: string, file: string): Promise<AudioRead> {
  if (!isAudioPath(file)) return { ok: false, status: 400, reason: 'not an audio path' };
  const abs = projectPath(root, ...file.split('/'));
  let realRoot: string;
  let realDir: string;
  try {
    [realRoot, realDir] = await Promise.all([realpath(root), realpath(join(root, AUDIO_DIR))]);
  } catch {
    return { ok: false, status: 404, reason: 'no audio folder' };
  }
  if (!inside(realRoot, realDir))
    return { ok: false, status: 403, reason: 'audio/ leads outside the project' };
  let real: string;
  try {
    real = await realpath(abs);
  } catch {
    return { ok: false, status: 404, reason: 'no such file' };
  }
  if (!inside(realDir, real))
    return { ok: false, status: 403, reason: 'the file is outside audio/ (a link leads out)' };
  const s = await stat(real).catch(() => null);
  if (!s || !s.isFile()) return { ok: false, status: 404, reason: 'not a file' };
  if (s.size > MAX_AUDIO_BYTES)
    return { ok: false, status: 413, reason: `larger than ${MAX_AUDIO_BYTES / 1024 / 1024} MB` };
  return { ok: true, abs: real, bytes: s.size };
}

export type AudioResponse = { status: number; contentType: string; body: Uint8Array | string };

/** The answer to one `rr-audio:` request (the whole file; the page decodes it as a whole). */
export async function serveAudio(root: string, url: string): Promise<AudioResponse> {
  const text = { contentType: 'text/plain; charset=utf-8' };
  const p = parseAudioUrl(url);
  if (!p.ok) return { status: 400, body: `bad request (${p.why})`, ...text };
  const r = await readAudioFile(root, p.file);
  if (!r.ok) return { status: r.status, body: r.reason, ...text };
  try {
    return { status: 200, contentType: audioMime(p.file), body: await readFile(r.abs) };
  } catch (e) {
    return { status: 404, body: `could not read: ${String(e)}`, ...text };
  }
}

/**
 * Copies audio files (absolute OS paths, e.g. dropped from Finder) into `<root>/audio/`. A name
 * that is taken becomes `<name>-2.<ext>`. A file that is not an audio file, not a regular file,
 * too large or not readable is skipped with its reason; the rest still go in.
 */
export async function importAudioFiles(root: string, paths: unknown): Promise<AudioImportResult> {
  if (!Array.isArray(paths)) return { ok: false, reason: 'no files given' };
  if (paths.length > MAX_AUDIO_IMPORT)
    return { ok: false, reason: `at most ${MAX_AUDIO_IMPORT} files per drop` };
  const dir = projectPath(root, AUDIO_DIR);
  try {
    await assertRealInside(root, dir);
    await mkdir(dir, { recursive: true });
    await assertRealInside(root, dir);
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
  const imported: { from: string; file: string }[] = [];
  const skipped: { from: string; reason: string }[] = [];
  for (const from of paths) {
    const skip = (reason: string) => void skipped.push({ from: String(from), reason });
    if (typeof from !== 'string' || !isAbsolute(from)) {
      skip('not an absolute file path');
      continue;
    }
    const name = basename(from);
    if (!hasAudioExtension(name)) {
      skip('not an audio file (wav, flac, ogg, mp3, m4a)');
      continue;
    }
    const bad = nameProblem(name);
    if (bad) {
      skip(bad);
      continue;
    }
    const s = await stat(from).catch(() => null);
    if (!s || !s.isFile()) {
      skip('not a readable file');
      continue;
    }
    if (s.size > MAX_AUDIO_BYTES) {
      skip(`larger than ${MAX_AUDIO_BYTES / 1024 / 1024} MB`);
      continue;
    }
    const dot = name.lastIndexOf('.');
    const taken = new Set((await readdir(dir).catch(() => [])).map((n) => n.toLowerCase()));
    let target = '';
    try {
      // COPYFILE_EXCL: a name taken meanwhile fails instead of overwriting; try the next one
      for (let tries = 0; tries < 20; tries++) {
        const candidate = uniqueName(name.slice(0, dot), name.slice(dot), (n) =>
          taken.has(n.toLowerCase()),
        );
        try {
          await copyFile(from, join(dir, candidate), constants.COPYFILE_EXCL);
          target = candidate;
          break;
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
          taken.add(candidate.toLowerCase());
        }
      }
    } catch (e) {
      skip(`could not copy: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    if (target === '') skip('could not find a free name');
    else imported.push({ from, file: `${AUDIO_DIR}/${target}` });
  }
  return { ok: true, imported, skipped };
}
