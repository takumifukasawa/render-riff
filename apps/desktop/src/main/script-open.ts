/**
 * SB06 (decision 0022 E): "Open in editor" for a project script. The path is closed to the
 * project's `scripts/` folder (project-relative, no `..`, no symlink out of it, a `.ts` file that
 * exists); the OS side (`shell.openPath`, or in e2e builds a record) is injected.
 *
 * Plain Node, no Electron.
 */
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { ScriptOpenResult } from '../shared/script-tools';
import { SCRIPTS_DIR } from '../shared/scripts';

/** The absolute path of project-relative `file`, or null when it is not a script of `root`. */
export async function resolveScriptFile(root: string, file: string): Promise<string | null> {
  if (!file.startsWith(`${SCRIPTS_DIR}/`) || !file.endsWith('.ts') || file.includes('\0'))
    return null;
  if (file.split('/').includes('..')) return null;
  const abs = join(root, ...file.split('/'));
  try {
    if (!(await stat(abs)).isFile()) return null;
    const [real, dir] = await Promise.all([realpath(abs), realpath(join(root, SCRIPTS_DIR))]);
    const rel = relative(dir, real);
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel) || rel.split(sep).includes('..'))
      return null;
    return abs;
  } catch {
    return null;
  }
}

/**
 * Hands the file to the OS's default app. RB01: not ok says why (not a script of this project,
 * gone, or the OS could not open it: `open` throws / rejects).
 */
export async function openScriptFile(
  root: string,
  file: string,
  open: (abs: string) => Promise<void> | void,
): Promise<ScriptOpenResult> {
  const abs = await resolveScriptFile(root, file);
  if (!abs)
    return {
      ok: false,
      reason: `not a .ts file under scripts/ of this project, or it is gone (moved / deleted)`,
    };
  try {
    await open(abs);
  } catch (e) {
    return {
      ok: false,
      reason: `the OS could not open it: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
  return { ok: true };
}
