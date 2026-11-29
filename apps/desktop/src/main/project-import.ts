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
import { cp, mkdir, readdir, readFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { PROJECT_FILE } from '../shared/project';
import { SAMPLE_PROJECT_ENTRIES, type ImportSummary } from '../shared/project-switch';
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

const MAX_FILES = 5000;

/** Files under `root` (relative, `/`-separated, sorted); dot-files, node_modules, symlinks skipped. */
async function walk(root: string, rel = '', out: string[] = []): Promise<string[]> {
  for (const d of await readdir(join(root, rel), { withFileTypes: true })) {
    if (d.name.startsWith('.') || d.name === 'node_modules' || d.isSymbolicLink()) continue;
    const r = rel === '' ? d.name : `${rel}/${d.name}`;
    if (d.isDirectory()) await walk(root, r, out);
    else if (d.isFile() && out.length < MAX_FILES) out.push(r);
  }
  return out.sort();
}

const run = (cwd: string, args: string[]): Promise<string | null> =>
  new Promise((resolve) =>
    execFile('git', args, { cwd, maxBuffer: 64 << 20 }, (err, stdout) =>
      resolve(err ? null : stdout),
    ),
  );

const nul = (s: string) => s.split('\0').filter((p) => p !== '');

async function differs(a: string, b: string): Promise<boolean> {
  const [sa, sb] = await Promise.all([stat(a).catch(() => null), stat(b).catch(() => null)]);
  if (!sa || !sb || sa.size !== sb.size) return true;
  const [ba, bb] = await Promise.all([readFile(a), readFile(b)]);
  return !ba.equals(bb);
}

/**
 * The user's files in `root` (relative paths), or null when `mode` is `git` and git cannot answer
 * (the caller then retries with `compare`). `project.json` is never part of it.
 */
export async function findUserWork(opts: {
  root: string;
  sampleDir: string;
  mode: UserWorkMode;
}): Promise<string[] | null> {
  const all = (await walk(opts.root)).filter((f) => f !== PROJECT_FILE);
  if (opts.mode === 'git') {
    const tracked = await run(opts.root, ['ls-files', '-z']);
    const modified = await run(opts.root, ['ls-files', '-z', '-m']);
    if (tracked === null || modified === null) return null;
    const sample = new Set(nul(tracked));
    for (const m of nul(modified)) sample.delete(m);
    return all.filter((f) => !sample.has(f));
  }
  if (opts.mode === 'entries') {
    const entries: readonly string[] = SAMPLE_PROJECT_ENTRIES;
    return all.filter((f) => !entries.includes(f.split('/')[0]!));
  }
  const out: string[] = [];
  for (const f of all) if (await differs(join(opts.root, f), join(opts.sampleDir, f))) out.push(f);
  return out;
}

export function summarizeUserWork(files: readonly string[]): ImportSummary {
  const counts = new Map<string, number>();
  for (const f of files) {
    const i = f.indexOf('/');
    const folder = i < 0 ? '.' : f.slice(0, i);
    counts.set(folder, (counts.get(folder) ?? 0) + 1);
  }
  const folders = [...counts]
    .map(([folder, count]) => ({ folder, count }))
    .sort((a, b) => a.folder.localeCompare(b.folder));
  return { total: files.length, folders };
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
