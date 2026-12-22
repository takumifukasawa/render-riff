/**
 * F6-8: the export's file system on Node (`ExportFs`, write.ts). Listings never follow a link
 * (a linked file or folder is left out, so nothing outside the listed folder is read or copied);
 * a project listing also leaves out hidden names and `node_modules`. `rmdir` is the plain
 * non-recursive one: nothing here deletes a folder with content.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  rename,
  rmdir,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import type { ExportFs } from './write';

/** Most files one listing returns (a folder with more is refused: not a project / export folder). */
export const MAX_EXPORT_LISTED_FILES = 20000;
const MAX_DEPTH = 16;
/** Names the OS drops into any folder; an export folder holding only these counts as empty. */
const OS_FILES: readonly string[] = ['.DS_Store', 'Thumbs.db', 'desktop.ini'];

async function list(dir: string, project: boolean): Promise<string[] | null> {
  const out: string[] = [];
  const walk = async (abs: string, rel: string, depth: number): Promise<void> => {
    const entries = await readdir(abs, { withFileTypes: true });
    for (const e of entries) {
      if (project && (e.name.startsWith('.') || e.name === 'node_modules')) continue;
      if (OS_FILES.includes(e.name)) continue;
      const path = rel === '' ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (depth >= MAX_DEPTH) throw new Error(`${dir}: folders nested deeper than ${MAX_DEPTH}`);
        await walk(join(abs, e.name), path, depth + 1);
      } else if (e.isFile() || !project) {
        // an export folder lists links and special files too (they make it "not empty")
        out.push(path);
        if (out.length > MAX_EXPORT_LISTED_FILES)
          throw new Error(`${dir}: more than ${MAX_EXPORT_LISTED_FILES} files`);
      }
    }
  };
  try {
    await walk(dir, '', 0);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT' && out.length === 0) return null;
    throw e;
  }
  return out.sort();
}

export const nodeExportFs: ExportFs = {
  listFiles: list,
  readText: (path) => readFile(path, 'utf8'),
  info: async (path) => {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
    return { hash: hash.digest('hex'), bytes: (await stat(path)).size };
  },
  writeFile: (path, text) => writeFile(path, text, 'utf8'),
  copyFile: (from, to) => copyFile(from, to),
  mkdir: async (path) => void (await mkdir(path, { recursive: true })),
  rename: (from, to) => rename(from, to),
  unlink: (path) => unlink(path),
  rmdir: (path) => rmdir(path),
};
