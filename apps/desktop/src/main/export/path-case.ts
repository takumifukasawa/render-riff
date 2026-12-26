/**
 * M4F1: the export folder on a file system that ignores case (the default of macOS and Windows).
 * `wood.png` and `Wood.png` are one file there, and a file moved onto the other name keeps the old
 * spelling. So paths are compared by `pathKey`, and the new spelling is given afterwards.
 */
import { join } from 'node:path';
import { EXPORT_MANIFEST_FILE } from '../../shared/export/manifest';
import type { ExportFs } from './write';

/** Equal for names that such a file system may take for one. */
export const pathKey = (path: string): string =>
  path.normalize('NFD').toUpperCase().toLowerCase().normalize('NFC');

/** Does `dir`, whose files are `files`, ignore case? Asked by reading, a check writes nothing. */
export async function ignoresCase(
  fs: ExportFs,
  dir: string,
  files: readonly string[],
): Promise<boolean> {
  const other = EXPORT_MANIFEST_FILE.toUpperCase();
  if (!files.includes(EXPORT_MANIFEST_FILE) || files.includes(other)) return false;
  return fs.info(join(dir, other)).then(
    () => true,
    () => false,
  );
}

/**
 * Gives the files under `dir` (which ignores case) the spelling of `wanted`, folders included.
 * Returns what could not be renamed, `[name on the disk, wanted name]`: only the spelling is off then.
 */
export async function respell(
  fs: ExportFs,
  dir: string,
  wanted: readonly string[],
  noLink: (path: string) => Promise<void>,
): Promise<[string, string][]> {
  let names = (await fs.listFiles(dir, false)) ?? [];
  const failed = new Map<string, string>();
  for (const path of wanted) {
    if (names.includes(path)) continue;
    const key = pathKey(path);
    const have = names.find((n) => pathKey(n) === key)?.split('/');
    if (!have) continue;
    for (const [i, name] of path.split('/').entries()) {
      if (have[i] === name) continue;
      const from = have.slice(0, i + 1).join('/');
      const to = [...have.slice(0, i), name].join('/');
      if (failed.has(from)) continue;
      await noLink(from);
      try {
        await fs.rename(join(dir, ...from.split('/')), join(dir, ...to.split('/')));
      } catch {
        failed.set(from, to);
        continue;
      }
      have[i] = name;
      names = names.map((n) =>
        n === from || n.startsWith(`${from}/`) ? to + n.slice(from.length) : n,
      );
    }
  }
  return [...failed];
}
