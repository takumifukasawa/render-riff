/**
 * The last-good file (T410): read + atomic write. One file per project folder (RV01):
 * `<userData>/last-good/<key>.json` (main/last-good-name.ts); the temp file is written next to it
 * and renamed over it, so a crash mid-write leaves the previous file whole.
 * A missing, unreadable, oversized (R411) or foreign file reads as null (the app then starts from
 * its defaults).
 */
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { MAX_LAST_GOOD_FILE_BYTES, parseLastGood, type LastGood } from '../shared/last-good';
import { LEGACY_LAST_GOOD_FILE, lastGoodPath } from './last-good-name';

export { lastGoodPath } from './last-good-name';

/**
 * The last-good file of `root`, after moving a pre-RV01 `<userData>/last-good.json` there once:
 * the single old file belonged to whatever project was open, so the first project that opens
 * takes it (a rename: no other project ever sees it). Leaves an existing per-project file alone.
 */
export async function migrateLastGood(userData: string, root: string): Promise<string> {
  const target = lastGoodPath(userData, root);
  if (await stat(target).catch(() => null)) return target;
  const legacy = join(userData, LEGACY_LAST_GOOD_FILE);
  if (!(await stat(legacy).catch(() => null))) return target;
  try {
    await mkdir(dirname(target), { recursive: true });
    await rename(legacy, target);
  } catch {
    /* a failed move: start this project without it */
  }
  return target;
}

const ready = new Map<string, Promise<string>>();

/** `migrateLastGood` once per (userData, root) in this process: the path every reader / writer uses. */
export function lastGoodFile(userData: string, root: string): Promise<string> {
  const key = `${userData}\0${root}`;
  let p = ready.get(key);
  if (!p) {
    p = migrateLastGood(userData, root);
    ready.set(key, p);
  }
  return p;
}

export async function readLastGood(path: string): Promise<LastGood | null> {
  try {
    // R411: the size is checked on disk first (like the scene file)
    if ((await stat(path)).size > MAX_LAST_GOOD_FILE_BYTES) return null;
    return parseLastGood(JSON.parse(await readFile(path, 'utf8')));
  } catch {
    return null;
  }
}

export async function writeLastGood(path: string, data: LastGood): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  await writeFile(tmp, JSON.stringify(data), 'utf8');
  await rename(tmp, path);
}
