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
  parseProjectFile,
  serializeProjectFile,
} from '../shared/project';
import { renamedPath, type RenamedItem } from '../shared/project-rename-refs';
import { assertRealInside } from './project-root';

async function readProject(root: string) {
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
  try {
    const r = await readProject(root);
    if (!r.ok) return { moved: [], problem: `project.json is unusable (${r.problem})` };
    const { files, moved } = renameFunctionFiles(cur, functionFilesOf(r.project.settings), item);
    if (moved.length === 0) return { moved: [], problem: null };
    const text = serializeProjectFile({
      ...r.project,
      settings: withFunctionFiles(r.project.settings, files),
    });
    const dest = join(root, PROJECT_FILE);
    const tmp = `${dest}.${process.pid}.${++seq}.tmp`;
    await writeFile(tmp, text, 'utf8');
    try {
      await rename(tmp, dest);
    } catch (e) {
      await unlink(tmp).catch(() => {});
      throw e;
    }
    return { moved, problem: null };
  } catch (e) {
    return { moved: [], problem: e instanceof Error ? e.message : String(e) };
  }
}
