import { constants as fsConstants } from 'node:fs';
import { copyFile, lstat, rm } from 'node:fs/promises';

/**
 * Copy `from` to the `.bad` backup `to` without following a link at `to` (a symlink there, even a
 * dangling one, would otherwise make the copy write to an arbitrary path). A link or anything that
 * is not a regular file is refused; an older regular backup is replaced. `COPYFILE_EXCL` (O_EXCL)
 * also refuses a link planted between the check and the copy.
 */
export async function copyBackupNoLinks(from: string, to: string): Promise<void> {
  const st = await lstat(to).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return null;
    throw e;
  });
  if (st !== null) {
    if (!st.isFile()) throw new Error(`backup destination is not a regular file (refused): ${to}`);
    await rm(to);
  }
  await copyFile(from, to, fsConstants.COPYFILE_EXCL);
}
