/**
 * Where a project's last-good file lives (RV01, review try-out F1): one file per project folder,
 * `<userData>/last-good/<key>.json`, key = the first 16 hex digits of sha256(absolute root). A
 * project switch therefore never restores another project's shader text or scene. Dependency-free
 * (node only) so the e2e tests can compute the same path.
 */
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';

/** The folder under userData that holds the per-project last-good files. */
export const LAST_GOOD_DIR = 'last-good';
/** The single file of builds before RV01 (migrated to the first project that opens). */
export const LEGACY_LAST_GOOD_FILE = 'last-good.json';

export function lastGoodKey(root: string): string {
  return createHash('sha256').update(resolve(root)).digest('hex').slice(0, 16);
}

export function lastGoodPath(userData: string, root: string): string {
  return join(userData, LAST_GOOD_DIR, `${lastGoodKey(root)}.json`);
}
