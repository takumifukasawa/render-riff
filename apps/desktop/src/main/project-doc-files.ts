/**
 * G5P4: main reads the documents of a document folder (`post/*.post.json`,
 * shared/project-doc-folders.ts) for the Project panel's Rename and Delete. Read only, bounded.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import type { DocFolder } from '../shared/project-doc-folders';
import { assertRealInside, projectPath } from './project-root';

/** Document files read at most in one folder, and the largest one. */
const MAX_DOC_FILES = 256;
const MAX_DOC_BYTES = 256 * 1024;

/** The document file names of folder `f` (sorted; empty without the folder). */
export const listDocFiles = async (root: string, f: DocFolder): Promise<string[]> =>
  (await readdir(projectPath(root, f.folder)).catch(() => [] as string[]))
    .filter((n) => n.endsWith(f.suffix))
    .sort()
    .slice(0, MAX_DOC_FILES);

/** The text of document `name`; throws when it cannot be read. */
export async function readDocFile(root: string, f: DocFolder, name: string): Promise<string> {
  const path = projectPath(root, f.folder, name);
  await assertRealInside(root, path);
  if ((await stat(path)).size > MAX_DOC_BYTES) throw new Error('too large');
  return readFile(path, 'utf8');
}
