/**
 * The in-app folder browser's file system side (UI04, decision 0017): list the sub-folders of one
 * folder, create a folder, check a folder chosen for Open / New Project. Plain functions.
 *
 * Guards: only the one folder the user navigated to is read (no recursion, no search); the folder
 * is resolved with realpath first (a symbolic link loop is refused: ELOOP), and the answer carries
 * the canonical path so that following links can never make a path grow forever; entries are
 * counted (folders and scanned entries) and timed, an over-large or slow folder answers with what
 * it has and `truncated`; files are never listed, a hidden folder only when asked for.
 */
import { mkdir, opendir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, parse } from 'node:path';
import {
  folderNameProblem,
  LIST_TIME_LIMIT_MS,
  MAX_LISTED_FOLDERS,
  MAX_SCANNED_ENTRIES,
  type BrowseResult,
  type FolderEntry,
  type FolderListing,
  type FolderPlace,
} from '../shared/folder-browse';
import { PROJECT_FILE } from '../shared/project';

export type ListOptions = {
  showHidden?: boolean;
  maxFolders?: number;
  maxScanned?: number;
  timeLimitMs?: number;
};

const isDir = (p: string): Promise<boolean> =>
  stat(p).then(
    (s) => s.isDirectory(),
    () => false,
  );
const isFile = (p: string): Promise<boolean> =>
  stat(p).then(
    (s) => s.isFile(),
    () => false,
  );

/** "Cannot open this folder" in the words the page shows. */
function failText(e: unknown): string {
  const code = (e as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'ELOOP') return 'That folder is a symbolic link loop';
  if (code === 'ENOENT') return 'That folder does not exist';
  if (code === 'ENOTDIR') return 'That is not a folder';
  if (code === 'EACCES' || code === 'EPERM') return 'No permission to open that folder';
  return `Cannot open that folder (${code ?? 'error'})`;
}

export async function listFolders(
  path: string,
  o: ListOptions = {},
): Promise<BrowseResult<{ listing: FolderListing }>> {
  if (typeof path !== 'string' || path === '' || !isAbsolute(path))
    return { ok: false, reason: 'The folder path must be absolute' };
  const maxFolders = o.maxFolders ?? MAX_LISTED_FOLDERS;
  const maxScanned = o.maxScanned ?? MAX_SCANNED_ENTRIES;
  const deadline = Date.now() + (o.timeLimitMs ?? LIST_TIME_LIMIT_MS);
  let real: string;
  try {
    real = await realpath(path);
    if (!(await isDir(real))) return { ok: false, reason: 'That is not a folder' };
  } catch (e) {
    return { ok: false, reason: failText(e) };
  }
  const entries: FolderEntry[] = [];
  let truncated: FolderListing['truncated'] = null;
  let scanned = 0;
  try {
    const dir = await opendir(real);
    try {
      for await (const d of dir) {
        if (++scanned > maxScanned) {
          truncated = 'entries';
          break;
        }
        if (Date.now() > deadline) {
          truncated = 'time';
          break;
        }
        if (!o.showHidden && d.name.startsWith('.')) continue;
        const link = d.isSymbolicLink();
        if (!d.isDirectory() && !link) continue;
        // a link counts only when its target is a folder (a loop / dangling link is skipped)
        if (link && !(await isDir(join(real, d.name)))) continue;
        if (entries.length >= maxFolders) {
          truncated = 'entries';
          break;
        }
        entries.push({ name: d.name, project: false, link });
      }
    } finally {
      await dir.close().catch(() => {});
    }
  } catch (e) {
    return { ok: false, reason: failText(e) };
  }
  // the project mark: one stat per folder, in small batches, inside the same time limit
  for (let i = 0; i < entries.length; i += 32) {
    if (Date.now() > deadline) {
      truncated ??= 'time';
      break;
    }
    await Promise.all(
      entries.slice(i, i + 32).map(async (e) => {
        e.project = await isFile(join(real, e.name, PROJECT_FILE));
      }),
    );
  }
  entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  const up = dirname(real);
  return {
    ok: true,
    listing: {
      path: real,
      parent: up === real || parse(real).root === real ? null : up,
      entries,
      truncated,
      project: await isFile(join(real, PROJECT_FILE)),
    },
  };
}

/** A new sub-folder `name` of `parent` (never over something that exists). Resolves its path. */
export async function createFolder(
  parent: string,
  name: string,
): Promise<BrowseResult<{ path: string }>> {
  if (typeof parent !== 'string' || !isAbsolute(parent))
    return { ok: false, reason: 'The folder path must be absolute' };
  if (typeof name !== 'string') return { ok: false, reason: 'Type a name for the folder' };
  const problem = folderNameProblem(name);
  if (problem) return { ok: false, reason: problem };
  let real: string;
  try {
    real = await realpath(parent);
    if (!(await isDir(real))) return { ok: false, reason: 'That is not a folder' };
  } catch (e) {
    return { ok: false, reason: failText(e) };
  }
  const target = join(real, name.trim());
  try {
    await mkdir(target); // not recursive: fails when it exists
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return {
      ok: false,
      reason: code === 'EEXIST' ? 'A file or folder with that name already exists' : failText(e),
    };
  }
  return { ok: true, path: target };
}

/** Open Project: an existing folder. Resolves the canonical path. */
export async function checkOpenTarget(path: string): Promise<BrowseResult<{ path: string }>> {
  if (typeof path !== 'string' || !isAbsolute(path))
    return { ok: false, reason: 'The folder path must be absolute' };
  try {
    const real = await realpath(path);
    if (!(await isDir(real))) return { ok: false, reason: 'That is not a folder' };
    return { ok: true, path: real };
  } catch (e) {
    return { ok: false, reason: failText(e) };
  }
}

/** New Project: the folder must be new or empty (its parent must exist). Keeps the typed name. */
export async function checkNewTarget(path: string): Promise<BrowseResult<{ path: string }>> {
  if (typeof path !== 'string' || !isAbsolute(path))
    return { ok: false, reason: 'The folder path must be absolute' };
  const s = await stat(path).catch(() => null);
  if (s) {
    if (!s.isDirectory()) return { ok: false, reason: 'That is a file, not a folder' };
    const r = await listAny(path);
    if (r) return { ok: false, reason: 'The folder is not empty: pick or create an empty folder' };
    return checkOpenTarget(path);
  }
  const parent = await checkOpenTarget(dirname(path));
  if (!parent.ok) return parent;
  const name = basename(path);
  const problem = folderNameProblem(name);
  if (problem) return { ok: false, reason: problem };
  return { ok: true, path: join(parent.path, name) };
}

/** True when the folder has any entry (hidden ones too: a .git makes it not empty). */
async function listAny(path: string): Promise<boolean> {
  const dir = await opendir(path).catch(() => null);
  if (!dir) return true; // unreadable = treat as not empty
  try {
    for await (const _ of dir) return true;
    return false;
  } finally {
    await dir.close().catch(() => {});
  }
}

/** The quick places: the home folder, the usual user folders that exist, drive roots on Windows. */
export async function defaultPlaces(
  home = homedir(),
  platform: string = process.platform,
): Promise<FolderPlace[]> {
  const places: FolderPlace[] = [{ name: 'Home', path: home }];
  for (const n of ['Desktop', 'Documents', 'Downloads'])
    if (await isDir(join(home, n))) places.push({ name: n, path: join(home, n) });
  if (platform === 'win32')
    for (let c = 67; c <= 90; c++) {
      const root = `${String.fromCharCode(c)}:\\`;
      if (await isDir(root)) places.push({ name: root, path: root });
    }
  return places;
}
