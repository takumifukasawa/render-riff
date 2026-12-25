/**
 * Project panel file operations (PB02, decision 0016 Q124), main side: New Folder, New Shader,
 * Rename, Delete (to the OS trash, never unlink), Reveal in Finder / Explorer, Copy Path. Every
 * project path goes through `projectPath` (lexical: no `..`, no absolute segment, never the root
 * itself) and `assertRealInside` right before the disk access (no symlink leads out); names follow
 * `nameProblem` (shared/project-files.ts); nothing is ever overwritten; `project.json` is never
 * renamed, trashed or created by a rename; PB04: nor the open scene or a folder holding it. A refusal is a `{ ok: false, reason }` the panel shows
 * inline; a malformed payload throws. The OS side (trash, reveal, clipboard) is injected
 * (`FileOpsHost`), so tests and e2e builds record it instead of touching the user's trash / Finder /
 * clipboard. Plain data + functions; the IPC wiring is project-files-ipc.ts.
 */
import type { Stats } from 'node:fs';
import { lstat, mkdir, readdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  MAX_TRASH_ITEMS,
  NEW_FOLDER_NAME,
  NEW_SHADER_NAME,
  PROTECTED_PROJECT_FILE,
  SHADER_EXTENSION,
  depthProblem,
  isProjectFilePath,
  isProjectRelPath,
  isWithin,
  joinPath,
  nameProblem,
  parentPath,
  uniqueName,
  type ProjectFileResult,
  type ProjectFileTarget,
  type ProjectTrashResult,
} from '../shared/project-files';
import { noRenameRefs, type ProjectRenameResult } from '../shared/project-rename-refs';
import { renamedParams } from '../shared/project-doc-folders';
import type { ProjectMidiTargets } from '../shared/project-midi';
import { renameProjectFunctionFiles } from './project-function-files';
import { renameProjectMidiParams } from './project-midi';
import { renameProjectRemoteParams } from './project-remote-rename';
import { commitSceneRewrites, discard, planSceneRewrites } from './project-files-rename';
import { assertRealInside, projectPath } from './project-root';
import { allPaths, holdWrites, pathsIn, type ProjectChange, type WriteGate } from './write-gate';

export type FileOpsHost = {
  /** The project folder (projectRoot()). */
  root: string;
  /** The app's recordings folder (`<userData>/recordings`). */
  recordingsDir: string;
  /** The text of a new shader file, and that of the folders whose shaders are of another kind. */
  shaderTemplate: string;
  shaderTemplates?: ReadonlyMap<string, string>;
  /** Move one file / folder to the OS trash (`shell.trashItem`). */
  trash(abs: string): Promise<void>;
  /** Show one file / folder in Finder / Explorer (`shell.showItemInFolder`). */
  reveal(abs: string): void;
  /** Put text on the clipboard. */
  copy(text: string): void;
  /**
   * PB04 / PF01: run a Rename / Delete with the names of the scenes it must not touch
   * (`scenes/<name>.scene.json`: the one main served the editor, the one the editor confirmed;
   * project-files-open-scene.ts), in the queue scene loads use, so neither interleaves with a
   * scene open. Rename / trash refuse those files and the folders holding them.
   */
  sceneGuard<T>(fn: (openScenes: readonly string[]) => Promise<T>): Promise<T>;
  /** RQ1: the gate of the app's own saves; Rename / Delete hold it (inside `sceneGuard`). */
  gate: WriteGate;
  /** G5P4: a Rename moved MIDI slots to a param's new id (the windows are told). */
  midiTargetsChanged?(targets: ProjectMidiTargets): void;
  /** Tests: the move of a staged scene file over its scene (PB06; default `fs.rename`). */
  commitFile?(tmp: string, dest: string): Promise<void>;
};

const fail = (reason: string) => ({ ok: false as const, reason });
const RENAME_PROJECT_FILE = 'the project file cannot be renamed';
const TRASH_PROJECT_FILE = 'the project file cannot be moved to the trash';

/**
 * PF01: `st` (an lstat result) is the project's own project.json, whatever the path spelled
 * (another case, a hard link): the same inode on the same device. The string checks catch the
 * usual spellings first with a clearer reason; this is the backstop.
 */
async function isProjectFileEntry(root: string, st: Stats): Promise<boolean> {
  const pj = await lstat(join(root, PROTECTED_PROJECT_FILE)).catch(() => null);
  return pj !== null && pj.ino === st.ino && pj.dev === st.dev;
}

/**
 * PB04: why `path` may not be renamed / trashed because of an open scene (the file itself or a
 * folder holding it; compared ignoring case: macOS / Windows disks are case-insensitive), or null.
 */
function openSceneProblem(openScenes: readonly string[], path: string): string | null {
  const p = path.toLowerCase();
  for (const name of openScenes) {
    const file = `scenes/${name}.scene.json`.toLowerCase();
    if (file === p) return `${path} is the scene open in the editor`;
    if (isWithin(file, p)) return `${path} holds the scene open in the editor (${file})`;
  }
  return null;
}
const segs = (rel: string) => (rel === '' ? [] : rel.split('/'));
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Absolute path of a project-relative path (`''` = the root), lexically and really inside. */
async function resolveRel(root: string, rel: string): Promise<string> {
  if (!isProjectRelPath(rel, { root: true })) throw new Error(`invalid project path: ${rel}`);
  const abs = rel === '' ? root : projectPath(root, ...segs(rel));
  await assertRealInside(root, abs);
  return abs;
}

/** An existing, listed (not a symlink) folder of the project, or the reason it is not one. */
async function folderAt(root: string, rel: string): Promise<{ abs: string } | { reason: string }> {
  const abs = await resolveRel(root, rel);
  const st = await lstat(abs).catch(() => null);
  if (!st) return { reason: `${rel || 'the project folder'} does not exist any more` };
  if (st.isSymbolicLink() || !st.isDirectory()) return { reason: `${rel} is not a folder` };
  return { abs };
}

async function namesIn(abs: string): Promise<Set<string>> {
  return new Set((await readdir(abs).catch(() => [] as string[])).map((n) => n.toLowerCase()));
}

/** Create a new item in `parent` under the first free default name. */
async function createIn(
  host: FileOpsHost,
  parent: string,
  base: string,
  ext: string,
  make: (abs: string) => Promise<void>,
): Promise<ProjectFileResult> {
  if (!isProjectRelPath(parent, { root: true })) throw new Error('invalid folder');
  const dir = await folderAt(host.root, parent);
  if ('reason' in dir) return fail(dir.reason);
  const taken = await namesIn(dir.abs);
  // a name that appeared between the listing and the create (EEXIST): try the next one
  for (let tries = 0; tries < 20; tries++) {
    const name = uniqueName(base, ext, (n) => taken.has(n.toLowerCase()));
    const rel = joinPath(parent, name);
    const deep = depthProblem(rel);
    if (deep) return fail(deep);
    const abs = projectPath(host.root, ...segs(rel));
    await assertRealInside(host.root, abs);
    try {
      await make(abs);
      return { ok: true, path: rel };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') return fail(errText(e));
      taken.add(name.toLowerCase());
    }
  }
  return fail('could not find a free name');
}

export function newFolder(host: FileOpsHost, parent: unknown): Promise<ProjectFileResult> {
  return createIn(host, parent as string, NEW_FOLDER_NAME, '', (abs) => mkdir(abs));
}

/** A new `.glsl` file from the folder's shader template (`wx`: never over an existing file). */
export function newShader(host: FileOpsHost, parent: unknown): Promise<ProjectFileResult> {
  const text = host.shaderTemplates?.get(parent as string) ?? host.shaderTemplate;
  return createIn(host, parent as string, NEW_SHADER_NAME, SHADER_EXTENSION, (abs) =>
    writeFile(abs, text, { encoding: 'utf8', flag: 'wx' }),
  );
}

export async function renameItem(
  host: FileOpsHost,
  path: unknown,
  name: unknown,
  functions?: unknown,
): Promise<ProjectRenameResult> {
  if (!isProjectRelPath(path)) throw new Error('invalid project path');
  if (typeof name !== 'string') throw new Error('invalid name');
  if (isProjectFilePath(path)) return fail(RENAME_PROJECT_FILE);
  return host.sceneGuard((open) =>
    holdWrites(host.gate, allPaths, (changed) =>
      renameUnguarded(host, open, path, name, functions, changed),
    ),
  );
}

async function renameUnguarded(
  host: FileOpsHost,
  openScenes: readonly string[],
  path: string,
  name: string,
  functions: unknown,
  changed: (c: ProjectChange) => void,
): Promise<ProjectRenameResult> {
  const open = openSceneProblem(openScenes, path);
  if (open) return fail(open);
  const problem = nameProblem(name);
  if (problem) return fail(problem);
  const parent = parentPath(path);
  const to = joinPath(parent, name);
  if (to === path) return { ok: true, path, refs: noRenameRefs() };
  if (to.toLowerCase() === PROTECTED_PROJECT_FILE)
    return fail(`"${PROTECTED_PROJECT_FILE}" is the project file's name`);
  const from = await resolveRel(host.root, path);
  const st = await lstat(from).catch(() => null);
  if (!st) return fail(`${path} does not exist any more`);
  if (st.isSymbolicLink()) return fail(`${path} is a link (not listed in the project)`);
  if (await isProjectFileEntry(host.root, st)) return fail(RENAME_PROJECT_FILE);
  const dest = projectPath(host.root, ...segs(to));
  await assertRealInside(host.root, dest);
  const there = await lstat(dest).catch(() => null);
  // the same entry under another case (a case-insensitive file system) is a case-only rename
  if (there && !(there.ino === st.ino && there.dev === st.dev))
    return fail(`"${name}" already exists in ${parent === '' ? 'the project folder' : parent}`);
  // PB06 (Q124 rewrite): the saved scenes that refer to the item are prepared first (a refusal
  // here leaves everything as it was), the item is renamed, then each scene is switched over
  const item = { from: path, to };
  const plan = await planSceneRewrites(host.root, openScenes, item);
  if ('reason' in plan) return fail(plan.reason);
  try {
    await rename(from, dest);
  } catch (e) {
    await discard(plan.staged);
    return fail(errText(e));
  }
  changed({ kind: 'renamed', item });
  const refs = await commitSceneRewrites(host.root, plan, item, host.commitFile);
  // PB07 (Q130): the fixed functions whose file moved keep using it after a restart
  refs.functionFiles = await renameProjectFunctionFiles(host.root, functions, item);
  // G5P4: a renamed post file renames its live params: the MIDI slots on them follow (the
  // timelines are the editor's documents: the panel edits them)
  const params = renamedParams(item);
  if (params) {
    const { slots, targets, problem: why } = await renameProjectMidiParams(host.root, params);
    refs.midi = { slots, problem: why };
    if (slots.length > 0 && why === null) host.midiTargetsChanged?.(targets);
    refs.remote = await renameProjectRemoteParams(host.root, params);
  }
  return { ok: true, path: to, refs };
}

/** Move items to the OS trash; an item inside another one of the list goes with its folder. */
export async function trashItems(host: FileOpsHost, paths: unknown): Promise<ProjectTrashResult> {
  if (
    !Array.isArray(paths) ||
    paths.length === 0 ||
    paths.length > MAX_TRASH_ITEMS ||
    !paths.every((p) => isProjectRelPath(p))
  )
    throw new Error('invalid project paths');
  const list = [...new Set(paths as string[])];
  if (list.some((p) => isProjectFilePath(p))) return fail(TRASH_PROJECT_FILE);
  return host.sceneGuard((open) =>
    holdWrites(host.gate, pathsIn(list), (changed) => trashUnguarded(host, open, list, changed)),
  );
}

async function trashUnguarded(
  host: FileOpsHost,
  openScenes: readonly string[],
  list: string[],
  changed: (c: ProjectChange) => void,
): Promise<ProjectTrashResult> {
  for (const p of list) {
    const open = openSceneProblem(openScenes, p);
    if (open) return fail(open);
  }
  const top = list.filter((p) => !list.some((q) => q !== p && isWithin(p, q)));
  const abs: string[] = [];
  for (const p of top) {
    const a = await resolveRel(host.root, p);
    const st = await lstat(a).catch(() => null);
    if (!st) return fail(`${p} does not exist any more`);
    if (await isProjectFileEntry(host.root, st)) return fail(TRASH_PROJECT_FILE);
    abs.push(a);
  }
  const done: string[] = [];
  for (let i = 0; i < top.length; i++) {
    try {
      await host.trash(abs[i]!);
      done.push(top[i]!);
      changed({ kind: 'trashed', path: top[i]! });
    } catch (e) {
      const moved = done.length > 0 ? ` (moved to the trash: ${done.join(', ')})` : '';
      return fail(`could not move ${top[i]} to the trash: ${errText(e)}${moved}`);
    }
  }
  return { ok: true, paths: done };
}

/**
 * Absolute path of a target (a project item / the root, the recordings folder / a recording), or
 * why it is refused. PF01: a recording goes through the same guard as a project item: not a
 * symbolic link, and really inside the recordings folder (Finder / the clipboard would otherwise
 * follow a link planted there).
 */
async function targetPath(
  host: FileOpsHost,
  target: ProjectFileTarget,
): Promise<{ abs: string } | { reason: string }> {
  if (target.scope === 'project') return { abs: await resolveRel(host.root, target.path) };
  if (target.file === undefined) return { abs: host.recordingsDir };
  const abs = join(host.recordingsDir, target.file);
  const st = await lstat(abs).catch(() => null);
  if (st?.isSymbolicLink())
    return { reason: `${target.file} is a link (not listed as a recording)` };
  await assertRealInside(host.recordingsDir, abs);
  return { abs };
}

export async function revealItem(
  host: FileOpsHost,
  target: ProjectFileTarget,
): Promise<ProjectFileResult> {
  const t = await targetPath(host, target);
  if ('reason' in t) return fail(t.reason);
  if (!(await lstat(t.abs).catch(() => null))) return fail('it does not exist any more');
  host.reveal(t.abs);
  return { ok: true, path: t.abs };
}

/**
 * Copy the path: project-relative (a recording: its file name; the root has none) or absolute.
 * Returns the copied text.
 */
export async function copyItemPath(
  host: FileOpsHost,
  target: ProjectFileTarget,
  absolute: boolean,
): Promise<ProjectFileResult> {
  let text: string;
  const t = await targetPath(host, target);
  if ('reason' in t) return fail(t.reason);
  if (absolute) text = t.abs;
  else if (target.scope === 'project') {
    if (target.path === '') return fail('the project folder has no project-relative path');
    text = target.path;
  } else {
    if (target.file === undefined) return fail('the recordings folder is not in the project');
    text = target.file;
  }
  host.copy(text);
  return { ok: true, path: text };
}
