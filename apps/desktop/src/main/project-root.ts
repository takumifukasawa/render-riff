/**
 * The project folder (PJ01, decision 0016): where the work lives (shaders, scenes, SDF maps, LUTs,
 * `project.json`). Every file IPC that reads or writes project files is rooted at the one folder
 * `projectRoot()` (main/project.ts) resolves once per app run (switching relaunches the app).
 *
 * Resolution, first match wins:
 *   1. unpackaged build + absolute RENDER_RIFF_SKETCH_ROOT (e2e / dev override; a packaged app
 *      ignores it)
 *   2. the last opened project recorded in `<userData>/projects.json`, if it is still a folder
 *   3. fallback: dev = the repo's `sketches/` (the sample project; dev runs keep writing there as
 *      before, its `scenes/` / `sdf/` / `vfx-*` are gitignored); packaged = `<userData>/sketches`
 *      (until PJ02's project picker)
 */
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  MAX_PROJECT_FILE_BYTES,
  PROJECT_FILE,
  newProject,
  parseProjectFile,
  projectNameFromFolder,
  serializeProjectFile,
  type Project,
} from '../shared/project';
import { PACKAGED_SAMPLE_DIR } from '../shared/project-switch';
import {
  projectsPath,
  readProjectsSync,
  recordOpenedProject,
  writeProjects,
} from './projects-file';

export const PROJECT_ROOT_ENV = 'RENDER_RIFF_SKETCH_ROOT';

export type ProjectRootSource = 'override' | 'last' | 'sample' | 'app-data';

export function resolveProjectRoot(opts: {
  packaged: boolean;
  userData: string;
  appPath: string;
  env: Record<string, string | undefined>;
  /** `projects.json` `last` (null = none). */
  last: string | null;
  isDir: (path: string) => boolean;
}): { root: string; source: ProjectRootSource } {
  if (!opts.packaged) {
    const override = opts.env[PROJECT_ROOT_ENV];
    if (override !== undefined && override !== '' && isAbsolute(override))
      return { root: override, source: 'override' };
  }
  if (opts.last !== null && isAbsolute(opts.last) && opts.isDir(opts.last))
    return { root: opts.last, source: 'last' };
  if (opts.packaged) return { root: join(opts.userData, 'sketches'), source: 'app-data' };
  // dev: app path is apps/desktop
  return { root: join(opts.appPath, '..', '..', 'sketches'), source: 'sample' };
}

/** The sample project folder: dev = the repo's `sketches/`, packaged = the shipped resources. */
export function sampleProjectDir(opts: {
  packaged: boolean;
  appPath: string;
  resourcesPath: string;
  env: Record<string, string | undefined>;
}): string {
  if (!opts.packaged) {
    // e2e / dev override (the e2e build's app path is out-e2e/main, not apps/desktop)
    const o = opts.env['RENDER_RIFF_SAMPLE_PROJECT'];
    if (o !== undefined && o !== '') return o;
    return join(opts.appPath, '..', '..', 'sketches');
  }
  return join(opts.resourcesPath, PACKAGED_SAMPLE_DIR);
}

export const FIRST_START_PICKER_ENV = 'RENDER_RIFF_FIRST_START_PICKER';

/**
 * PJ02: show the first-start project picker. A packaged app with no recorded (still existing)
 * project; an unpackaged run only when forced (dev keeps today's behaviour: the sample project is
 * the repo's sketches/), which is how the e2e tests reach it.
 */
export function shouldShowPicker(opts: {
  packaged: boolean;
  source: ProjectRootSource;
  env: Record<string, string | undefined>;
}): boolean {
  if (opts.packaged) return opts.source === 'app-data';
  return opts.env[FIRST_START_PICKER_ENV] === '1';
}

/** True when `path` is strictly inside `root` (not the root itself, not a sibling `root-x`). */
export function insideProject(root: string, path: string): boolean {
  const rel = relative(resolve(root), resolve(path));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

/**
 * `<root>/<segments...>`, refused when it resolves outside the project folder (defence in depth
 * under the per-IPC name checks: sketch / file / scene names never contain separators).
 */
export function projectPath(root: string, ...segments: string[]): string {
  const p = join(root, ...segments);
  if (segments.some((s) => isAbsolute(s)) || !insideProject(root, p))
    throw new Error(`path outside the project folder refused: ${segments.join('/')}`);
  return p;
}

/**
 * RV01 (review try-out L): `projectPath` is lexical only, so a symlinked `scenes/` or sketch
 * folder (or file) inside the project could still lead a read / write outside it. This resolves
 * the deepest existing part of `path` through the file system (realpath) and refuses it when it
 * lands outside the real project folder (the folder itself may be a link: it is resolved too).
 * Call it right before the disk access; a path whose parts do not exist yet passes (it is made
 * under a checked parent).
 */
export async function assertRealInside(root: string, path: string): Promise<void> {
  const [realRoot, real] = await Promise.all([realOrNearest(root), realOrNearest(path)]);
  const rel = relative(realRoot, real);
  if (rel.startsWith('..') || isAbsolute(rel))
    throw new Error(`path outside the project folder refused (a link leads out): ${path}`);
}

/** realpath of the deepest existing ancestor of `p`, with the parts that do not exist yet appended. */
async function realOrNearest(p: string): Promise<string> {
  let cur = resolve(p);
  const rest: string[] = [];
  for (;;) {
    const real = await realpath(cur).catch(() => null);
    if (real !== null) return rest.length === 0 ? real : join(real, ...rest.reverse());
    const up = dirname(cur);
    if (up === cur) return resolve(p);
    rest.push(cur.slice(up.length).replace(/^[\\/]+/, ''));
    cur = up;
  }
}

export type ProjectOpen = {
  project: Project;
  /** project.json was missing and has been written. */
  created: boolean;
  /** project.json exists but could not be used (left untouched; the folder name is used). */
  problem?: string;
};

/**
 * Open a project folder: create it when missing, read `project.json`, write one (named after the
 * folder) when there is none. A file that cannot be used is never overwritten (it may be a newer
 * build's): it is logged and the folder name stands in.
 */
export async function ensureProjectFile(
  root: string,
  log: (msg: string) => void = (m) => console.log(m),
): Promise<ProjectOpen> {
  await mkdir(root, { recursive: true });
  const file = join(root, PROJECT_FILE);
  const fallback = (problem: string): ProjectOpen => {
    log(`[project] ${file} ${problem}: using the folder name (the file is left as it is)`);
    return { project: newProject(projectNameFromFolder(root)), created: false, problem };
  };
  let text: string;
  try {
    const { size } = await stat(file);
    if (size > MAX_PROJECT_FILE_BYTES)
      return fallback(`is too large (${size} bytes, limit ${MAX_PROJECT_FILE_BYTES})`);
    text = await readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
      return fallback(`could not be read (${String(e)})`);
    const project = newProject(projectNameFromFolder(root));
    try {
      // `wx`: never replace a file another process wrote meanwhile
      await writeFile(file, serializeProjectFile(project), { encoding: 'utf8', flag: 'wx' });
    } catch (we) {
      if ((we as NodeJS.ErrnoException).code === 'EEXIST') return ensureProjectFile(root, log);
      throw we;
    }
    log(`[project] wrote ${file} (name "${project.name}")`);
    return { project, created: true };
  }
  const r = parseProjectFile(text);
  if (!r.ok) return fallback(`is unusable: ${r.problem}`);
  return { project: r.project, created: false };
}

/**
 * Switch to another project folder (`setProjectRoot`, used by PJ02's File > Open): the folder must
 * exist; it gets a project.json when it has none, is recorded as the last / most recent project in
 * `<userData>/projects.json`, and the app relaunches (0016: no in-place switch). The e2e / dev
 * override is dropped from the environment the relaunched app inherits, so it opens the recorded
 * project.
 */
export async function switchProject(
  folder: string,
  deps: {
    userData: string;
    env: Record<string, string | undefined>;
    relaunch: () => void;
    log?: (msg: string) => void;
  },
): Promise<void> {
  if (!isAbsolute(folder)) throw new Error(`project folder must be absolute: ${folder}`);
  const st = await stat(folder).catch(() => null);
  if (!st?.isDirectory()) throw new Error(`project folder is not a folder: ${folder}`);
  await ensureProjectFile(folder, deps.log);
  const file = projectsPath(deps.userData);
  await writeProjects(file, recordOpenedProject(readProjectsSync(file), folder));
  delete deps.env[PROJECT_ROOT_ENV];
  deps.relaunch();
}

/**
 * RV01 (review try-out F3 / M): relaunch through the normal quit. `app.exit()` skipped
 * `before-quit` (the active recording was never finalized, main/capture-quit.ts; the hosts were
 * not disposed) and closed the pages without their pagehide flushes (layout, last-good). Relaunch
 * first (Electron then starts the new instance when this one has quit), then quit.
 */
export function relaunchViaQuit(a: { relaunch(): void; quit(): void }): void {
  a.relaunch();
  a.quit();
}

/**
 * RV01 (review try-out L4): one project switch at a time in main. `busy` while one runs (a second
 * request is refused, not queued), `relaunching` for good once the app is quitting into the new
 * project. Plain data.
 */
export type SwitchGate = { busy: boolean; relaunching: boolean };

export function createSwitchGate(): SwitchGate {
  return { busy: false, relaunching: false };
}

export async function runGatedSwitch<T>(gate: SwitchGate, fn: () => Promise<T>): Promise<T> {
  if (gate.busy || gate.relaunching) throw new Error('a project switch is already in progress');
  gate.busy = true;
  try {
    return await fn();
  } finally {
    gate.busy = false;
  }
}
