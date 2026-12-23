/**
 * PB07 (decision 0016 Q130): main reads and writes the per-project function file map
 * (`settings.functionFiles` of `<project>/project.json`, shared/function-files.ts). Read: fresh
 * from the file every time (it is small, and a Rename must see what an earlier one wrote); any
 * problem reads as "no map" (every function uses its default path). Write: only through a Rename
 * (`renameProjectFunctionFiles`), the other settings and the name are kept, the file is replaced
 * atomically (temp file + rename in the same folder).
 */
import { readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  functionFilesOf,
  renameFunctionFiles,
  sanitizeFunctionFiles,
  withFunctionFiles,
  type FunctionFiles,
} from '../shared/function-files';
import {
  MAX_PROJECT_FILE_BYTES,
  PROJECT_FILE,
  newProject,
  parseProjectFile,
  projectNameFromFolder,
  serializeProjectFile,
} from '../shared/project';
import { renamedPath, type RenamedItem } from '../shared/project-rename-refs';
import { assertRealInside } from './project-root';

export async function readProject(root: string) {
  const file = join(root, PROJECT_FILE);
  await assertRealInside(root, file);
  const { size } = await stat(file);
  if (size > MAX_PROJECT_FILE_BYTES)
    return { ok: false as const, problem: 'project.json is too large' };
  return parseProjectFile(await readFile(file, 'utf8'));
}

/** The map of the project at `root` ({} when there is none, or the file is unusable). */
export async function readProjectFunctionFiles(root: string): Promise<FunctionFiles> {
  try {
    const r = await readProject(root);
    return r.ok ? functionFilesOf(r.project.settings) : {};
  } catch {
    return {};
  }
}

let seq = 0;

/** Replace `<root>/project.json` atomically (temp file + rename in the same folder). */
export async function writeProjectFile(root: string, text: string): Promise<void> {
  const dest = join(root, PROJECT_FILE);
  const tmp = `${dest}.${process.pid}.${++seq}.tmp`;
  await writeFile(tmp, text, 'utf8');
  try {
    await rename(tmp, dest);
  } catch (e) {
    await unlink(tmp).catch(() => {});
    throw e;
  }
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * VM1: rewrite `settings` of `<root>/project.json` under the file lock: `change` gets the settings
 * as they are now and returns the new ones (the same object = nothing is written). Everything else
 * in the file stays, also keys of the envelope and of `project` this build does not know. A project
 * without the file gets one. Returns the settings the file has now and why it was not written.
 */
export function updateProjectSettings(
  root: string,
  change: (settings: Record<string, unknown>) => Record<string, unknown>,
): Promise<{ settings: Record<string, unknown>; problem: string | null }> {
  return withProjectFileLock(async () => {
    let settings: Record<string, unknown> = {};
    try {
      let raw: Record<string, unknown>;
      try {
        const r = await readProject(root);
        if (!r.ok) return { settings, problem: `project.json is unusable (${r.problem})` };
        settings = r.project.settings;
        raw = JSON.parse(await readFile(join(root, PROJECT_FILE), 'utf8')) as typeof raw;
      } catch (e) {
        if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') throw e;
        const made = serializeProjectFile(newProject(projectNameFromFolder(root)));
        raw = JSON.parse(made) as typeof raw;
      }
      const next = change(settings);
      if (next === settings) return { settings, problem: null };
      const project = isObject(raw['project']) ? raw['project'] : {};
      const text = `${JSON.stringify({ ...raw, project: { ...project, settings: next } }, null, 2)}\n`;
      if (Buffer.byteLength(text) > MAX_PROJECT_FILE_BYTES)
        return { settings, problem: `project.json would be over ${MAX_PROJECT_FILE_BYTES} bytes` };
      await writeProjectFile(root, text);
      return { settings: next, problem: null };
    } catch (e) {
      return { settings, problem: e instanceof Error ? e.message : String(e) };
    }
  });
}

let chain: Promise<unknown> = Promise.resolve();

/**
 * Run `job` after every earlier project.json read-modify-write has finished (UI06: the Rename and
 * the Look edits both rewrite the file; a second one must not read before the first one wrote).
 */
export function withProjectFileLock<T>(job: () => Promise<T>): Promise<T> {
  const next = chain.then(job, job);
  chain = next.catch(() => {});
  return next;
}

/**
 * After `item` was renamed: every function in `current` (id -> the path it uses now, from the
 * editor) whose file moved gets its new path in project.json. Returns the ids moved, or why the
 * file could not be written (the rename itself is not undone: the function then follows for this
 * session only). Nothing is written when no function moved.
 */
export async function renameProjectFunctionFiles(
  root: string,
  current: unknown,
  item: RenamedItem,
): Promise<{ moved: string[]; problem: string | null }> {
  const cur = sanitizeFunctionFiles(current);
  // no function file moved: project.json is not even read
  if (!Object.values(cur).some((path) => renamedPath(path, item) !== null))
    return { moved: [], problem: null };
  return withProjectFileLock(async () => {
    try {
      const r = await readProject(root);
      if (!r.ok) return { moved: [], problem: `project.json is unusable (${r.problem})` };
      const { files, moved } = renameFunctionFiles(cur, functionFilesOf(r.project.settings), item);
      if (moved.length === 0) return { moved: [], problem: null };
      const text = serializeProjectFile({
        ...r.project,
        settings: withFunctionFiles(r.project.settings, files),
      });
      await writeProjectFile(root, text);
      return { moved, problem: null };
    } catch (e) {
      return { moved: [], problem: e instanceof Error ? e.message : String(e) };
    }
  });
}
