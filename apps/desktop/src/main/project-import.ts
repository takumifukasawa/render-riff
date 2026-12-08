/**
 * PJ04 (decision 0016 Q105): creating a new project from the fallback root offers importing the
 * work that lives there (scenes, SDF maps, LUTs, edited shaders). Detecting "user work":
 *   - `git`: dev, the root is the repo's `sketches/`: tracked + unmodified = sample, anything else
 *     (untracked, ignored, modified) = user work.
 *   - `compare`: a file absent from the sample folder or with different bytes (packaged; also dev
 *     when git is unavailable or the root is an e2e copy).
 *   - `entries`: root IS the sample folder and no git: only files outside SAMPLE_PROJECT_ENTRIES
 *     (an edited sample shader cannot be told apart then).
 * Nothing is ever moved or deleted in the old root. Plain functions.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { cp, mkdir, readdir, readFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  MAX_SCENE_FILE_BYTES,
  defaultScene,
  parseSceneFile,
  serializeSceneFile,
} from '@render-riff/scene';
import './scene-registry'; // V6R01: the built-in extensions' scene types
import { PROJECT_FILE } from '../shared/project';
import {
  SAMPLE_PROJECT_ENTRIES,
  type ImportCap,
  type ImportSummary,
} from '../shared/project-switch';
import { projectPath } from './project-root';

export type UserWorkMode = 'git' | 'compare' | 'entries';

/**
 * Which detection to try, in order; empty = import is not offered. A recorded project (`last`) is
 * never a source (project -> project copying is out of scope). Dev git mode only for the repo's own
 * `sketches/` (an e2e copy or a packaged root is compared to the sample).
 */
export function userWorkModes(opts: {
  source: 'override' | 'last' | 'sample' | 'app-data';
  packaged: boolean;
  rootIsSample: boolean;
}): UserWorkMode[] {
  if (opts.source === 'last') return [];
  return !opts.packaged && opts.rootIsSample ? ['git', 'entries'] : ['compare'];
}

/**
 * RV01 (review try-out M): every bound of a scan / an import. The walk stops after MAX_WALK_ENTRIES
 * directory entries (folders count too, so a deep or wide tree cannot keep main busy) or below
 * MAX_DEPTH; at most MAX_FILES files and MAX_IMPORT_BYTES in total are imported. Hitting one is
 * reported (`UserWork.capped`) and the confirm dialog says so: never a silent truncation.
 */
export type ImportLimits = { walkEntries: number; depth: number; files: number; bytes: number };
export const IMPORT_LIMITS: Readonly<ImportLimits> = {
  walkEntries: 50_000,
  depth: 32,
  files: 5000,
  bytes: 2 * 1024 * 1024 * 1024,
};

type Walked = { files: { rel: string; size: number }[]; capped: ImportCap | null };

/** Files under `root` (relative, `/`-separated, sorted); dot-files, node_modules, symlinks skipped. */
async function walk(root: string, limits: ImportLimits): Promise<Walked> {
  const out: Walked = { files: [], capped: null };
  let seen = 0;
  const visit = async (rel: string, depth: number): Promise<void> => {
    if (depth > limits.depth) {
      out.capped ??= 'depth';
      return;
    }
    for (const d of await readdir(join(root, rel), { withFileTypes: true })) {
      if (out.capped === 'entries') return;
      if (++seen > limits.walkEntries) {
        out.capped = 'entries';
        return;
      }
      if (d.name.startsWith('.') || d.name === 'node_modules' || d.isSymbolicLink()) continue;
      const r = rel === '' ? d.name : `${rel}/${d.name}`;
      if (d.isDirectory()) await visit(r, depth + 1);
      else if (d.isFile()) {
        const st = await stat(join(root, r)).catch(() => null);
        if (st) out.files.push({ rel: r, size: st.size });
      }
    }
  };
  await visit('', 0);
  out.files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return out;
}

const run = (cwd: string, args: string[]): Promise<string | null> =>
  new Promise((resolve) =>
    execFile('git', args, { cwd, maxBuffer: 64 << 20 }, (err, stdout) =>
      resolve(err ? null : stdout),
    ),
  );

const nul = (s: string) => s.split('\0').filter((p) => p !== '');

const sha256 = (path: string): Promise<string | null> =>
  new Promise((resolve) => {
    const h = createHash('sha256');
    createReadStream(path)
      .on('data', (c) => h.update(c))
      .on('error', () => resolve(null))
      .on('end', () => resolve(h.digest('hex')));
  });

/** RV01: size first, then a streamed hash (a large SDF map is never read into memory whole). */
async function differs(a: string, b: string, sizeA: number): Promise<boolean> {
  const sb = await stat(b).catch(() => null);
  if (!sb || sizeA !== sb.size) return true;
  const [ha, hb] = await Promise.all([sha256(a), sha256(b)]);
  return ha === null || hb === null || ha !== hb;
}

/**
 * RV01 (review try-out L, packaged first start): the scene file the app itself wrote when the
 * folder had none (the default scene, never edited) is not the user's work, so a first New
 * Project from a fresh `<userData>/sketches` does not offer to import it alone.
 */
export async function isUntouchedDefaultScene(
  path: string,
  size: number,
  file?: string,
): Promise<boolean> {
  if (size > MAX_SCENE_FILE_BYTES) return false;
  const text = await readFile(path, 'utf8').catch(() => null);
  if (text === null) return false;
  const r = parseSceneFile(text, {}, file);
  return r.ok && serializeSceneFile(r.scene) === serializeSceneFile(defaultScene());
}

/** What New Project would import: the files, their total size, and the bound that cut it short. */
export type UserWork = { files: string[]; bytes: number; capped: ImportCap | null };

/**
 * The user's files in `root` (relative paths), or null when `mode` is `git` and git cannot answer
 * (the caller then retries with `compare`). `project.json` is never part of it, nor an untouched
 * default scene (RV01). Bounded by `limits` (RV01): `capped` names the bound that was hit.
 */
export async function findUserWork(opts: {
  root: string;
  sampleDir: string;
  mode: UserWorkMode;
  limits?: ImportLimits;
}): Promise<UserWork | null> {
  const limits = opts.limits ?? IMPORT_LIMITS;
  const walked = await walk(opts.root, limits);
  const all = walked.files.filter((f) => f.rel !== PROJECT_FILE);
  let candidates: { rel: string; size: number }[];
  if (opts.mode === 'git') {
    const tracked = await run(opts.root, ['ls-files', '-z']);
    const modified = await run(opts.root, ['ls-files', '-z', '-m']);
    if (tracked === null || modified === null) return null;
    const sample = new Set(nul(tracked));
    for (const m of nul(modified)) sample.delete(m);
    candidates = all.filter((f) => !sample.has(f.rel));
  } else if (opts.mode === 'entries') {
    const entries: readonly string[] = SAMPLE_PROJECT_ENTRIES;
    candidates = all.filter((f) => !entries.includes(f.rel.split('/')[0]!));
  } else candidates = all;
  const work: UserWork = { files: [], bytes: 0, capped: walked.capped };
  for (const f of candidates) {
    const path = join(opts.root, f.rel);
    if (opts.mode === 'compare' && !(await differs(path, join(opts.sampleDir, f.rel), f.size)))
      continue;
    if (
      /^scenes\/[^/]+\.scene\.json$/.test(f.rel) &&
      (await isUntouchedDefaultScene(path, f.size, f.rel))
    )
      continue;
    if (work.files.length >= limits.files) {
      work.capped ??= 'files';
      break;
    }
    if (work.bytes + f.size > limits.bytes) {
      work.capped ??= 'bytes';
      continue; // a smaller file later may still fit
    }
    work.files.push(f.rel);
    work.bytes += f.size;
  }
  return work;
}

export function summarizeUserWork(work: UserWork): ImportSummary {
  const counts = new Map<string, number>();
  for (const f of work.files) {
    const i = f.indexOf('/');
    const folder = i < 0 ? '.' : f.slice(0, i);
    counts.set(folder, (counts.get(folder) ?? 0) + 1);
  }
  const folders = [...counts]
    .map(([folder, count]) => ({ folder, count }))
    .sort((a, b) => a.folder.localeCompare(b.folder));
  return { total: work.files.length, folders, bytes: work.bytes, capped: work.capped };
}

/** Copy `files` (relative to `from`) into `to`, replacing what is there (user files win). */
export async function copyUserWork(
  from: string,
  to: string,
  files: readonly string[],
): Promise<void> {
  for (const f of files) {
    const src = projectPath(from, ...f.split('/'));
    const dst = projectPath(to, ...f.split('/'));
    await mkdir(dirname(dst), { recursive: true });
    await cp(src, dst, { force: true });
  }
}
