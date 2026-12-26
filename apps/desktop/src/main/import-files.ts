/**
 * CA2 / M4U: copies files of the OS into one folder of the project (audio-files.ts: `audio/`,
 * texture-import.ts: `textures/`). Never overwrites: a taken name becomes `<name>-2.<ext>`. Plain Node.
 */
import { constants } from 'node:fs';
import { copyFile, mkdir, readdir, stat } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import type { FileImportResult } from '../shared/file-import';
import { uniqueName } from '../shared/project-files';
import { assertRealInside, projectPath } from './project-root';

export type ImportRules = {
  /** The folder in the project. */
  dir: string;
  maxFiles: number;
  maxBytes: number;
  /** The name the copy gets when it is free, or why the file is not taken. */
  nameOf: (name: string) => { stem: string; ext: string } | { reason: string };
};

export async function importFiles(
  root: string,
  paths: unknown,
  rules: ImportRules,
): Promise<FileImportResult> {
  if (!Array.isArray(paths)) return { ok: false, reason: 'no files given' };
  if (paths.length > rules.maxFiles)
    return { ok: false, reason: `at most ${rules.maxFiles} files per drop` };
  const dir = projectPath(root, rules.dir);
  try {
    await assertRealInside(root, dir);
    await mkdir(dir, { recursive: true });
    await assertRealInside(root, dir);
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
  const imported: { from: string; file: string }[] = [];
  const skipped: { from: string; reason: string }[] = [];
  for (const from of paths as unknown[]) {
    const r = await importOne(dir, from, rules);
    if ('reason' in r) skipped.push({ from: String(from), reason: r.reason });
    else imported.push({ from: String(from), file: `${rules.dir}/${r.name}` });
  }
  return { ok: true, imported, skipped };
}

async function importOne(
  dir: string,
  from: unknown,
  rules: ImportRules,
): Promise<{ name: string } | { reason: string }> {
  if (typeof from !== 'string' || !isAbsolute(from)) return { reason: 'not an absolute file path' };
  const name = rules.nameOf(basename(from));
  if ('reason' in name) return name;
  const s = await stat(from).catch(() => null);
  if (!s?.isFile()) return { reason: 'not a readable file' };
  if (s.size > rules.maxBytes) return { reason: `larger than ${rules.maxBytes / 1024 / 1024} MB` };
  const taken = new Set((await readdir(dir).catch(() => [])).map((n) => n.toLowerCase()));
  // COPYFILE_EXCL: a name taken meanwhile fails instead of overwriting; try the next one
  for (let tries = 0; tries < 20; tries++) {
    const free = uniqueName(name.stem, name.ext, (n) => taken.has(n.toLowerCase()));
    try {
      await copyFile(from, join(dir, free), constants.COPYFILE_EXCL);
      return { name: free };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST')
        return { reason: `could not copy: ${e instanceof Error ? e.message : String(e)}` };
      taken.add(free.toLowerCase());
    }
  }
  return { reason: 'could not find a free name' };
}
