/**
 * DA1: put a finished temp file in place as a NEW file: an existing one is never replaced (EEXIST).
 */
import { constants as fsConstants } from 'node:fs';
import { copyFile, link, rm } from 'node:fs/promises';

/** What `link` answers on a disk without hard links (exFAT, network disks; EISDIR: Windows). */
const NO_HARD_LINKS: ReadonlySet<string> = new Set([
  'ENOTSUP',
  'EOPNOTSUPP',
  'EPERM',
  'ENOSYS',
  'EISDIR',
]);

/**
 * `tmp` becomes `path`; throws EEXIST when there is one. `linked`: it is the same file (its mtime
 * included). `copied`: the disk has no hard links, so a reader may see the file half written.
 * The caller removes `tmp` when this throws.
 */
export async function moveExclusive(tmp: string, path: string): Promise<'linked' | 'copied'> {
  let how: 'linked' | 'copied' = 'linked';
  try {
    await link(tmp, path);
  } catch (e) {
    if (!NO_HARD_LINKS.has((e as NodeJS.ErrnoException).code ?? '')) throw e;
    await copyFile(tmp, path, fsConstants.COPYFILE_EXCL);
    how = 'copied';
  }
  await rm(tmp, { force: true });
  return how;
}
