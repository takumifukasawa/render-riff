/**
 * The last-good file (T410): read + atomic write. `<userData>/last-good.json`; the temp file is
 * written next to it and renamed over it, so a crash mid-write leaves the previous file whole.
 * A missing, unreadable or foreign file reads as null (the app then starts from its defaults).
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { LAST_GOOD_FILE, parseLastGood, type LastGood } from '../shared/last-good';

export function lastGoodPath(userData: string): string {
  return join(userData, LAST_GOOD_FILE);
}

export async function readLastGood(path: string): Promise<LastGood | null> {
  try {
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
