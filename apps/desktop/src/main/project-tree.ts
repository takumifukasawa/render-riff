/**
 * Read-only listing of the project folder for the Project panel (PJ03). Bounded: depth and entry
 * caps (`shared/project-tree.ts`); dot-files / dot-folders and `node_modules` are not listed;
 * symbolic links are skipped (nothing outside the project is shown). Every path is built with
 * `projectPath`, so it cannot leave the root. Folders are visited in name order so the entries
 * a cap keeps are deterministic. PB01: each entry carries its modification time (the list view).
 */
import { lstat, readdir, readFile } from 'node:fs/promises';
import {
  MAX_TREE_DEPTH,
  MAX_TREE_ENTRIES,
  type ProjectTreeEntry,
  type ProjectTreeListing,
} from '../shared/project-tree';
import { MAX_PROJECT_FILE_BYTES, PROJECT_FILE, parseProjectFile } from '../shared/project';
import { projectPath } from './project-root';

/** `project.json`'s name; null when absent, oversized or unusable. */
async function readProjectName(root: string): Promise<string | null> {
  try {
    const file = projectPath(root, PROJECT_FILE);
    const st = await lstat(file);
    if (!st.isFile() || st.size > MAX_PROJECT_FILE_BYTES) return null;
    const r = parseProjectFile(await readFile(file, 'utf8'));
    return r.ok ? r.project.name : null;
  } catch {
    return null;
  }
}

export const IGNORED_NAMES: readonly string[] = ['node_modules'];

/** Whether a directory entry name is listed. */
export function isListedName(name: string): boolean {
  return !name.startsWith('.') && !IGNORED_NAMES.includes(name);
}

export async function listProjectTree(root: string): Promise<ProjectTreeListing> {
  const entries: ProjectTreeEntry[] = [];
  let truncated = false;

  async function walk(rel: string[], depth: number): Promise<void> {
    const dirents = await readdir(rel.length === 0 ? root : projectPath(root, ...rel), {
      withFileTypes: true,
    }).catch(() => []);
    dirents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const d of dirents) {
      if (!isListedName(d.name)) continue;
      if (!d.isDirectory() && !d.isFile()) continue; // symlinks, sockets...
      if (entries.length >= MAX_TREE_ENTRIES) {
        truncated = true;
        return;
      }
      const segs = [...rel, d.name];
      const path = segs.join('/');
      const st = await lstat(projectPath(root, ...segs)).catch(() => null);
      if (d.isDirectory()) {
        if (!st?.isDirectory()) continue;
        entries.push({ path, kind: 'dir', bytes: 0, mtimeMs: st.mtimeMs });
        if (depth >= MAX_TREE_DEPTH) truncated = true;
        else await walk(segs, depth + 1);
      } else if (st?.isFile()) {
        entries.push({ path, kind: 'file', bytes: st.size, mtimeMs: st.mtimeMs });
      }
      if (truncated && entries.length >= MAX_TREE_ENTRIES) return;
    }
  }

  await walk([], 1);
  return { entries, truncated, projectName: await readProjectName(root) };
}
