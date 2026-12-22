/**
 * F6-8: main's check of the folder picked in the in-app folder browser for an export (UI04: no OS
 * dialog). The same rules the writer applies (write.ts), answered early so a refusal stays inside
 * the browser: absolute, outside the project and the app data folder, and missing (its parent
 * exists), empty, or holding a previous export's `export.json`. Plain Node, no Electron.
 */
import { stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { EXPORT_MANIFEST_FILE, checkExportFolder } from '../../shared/export/manifest';
import { folderNameProblem, type BrowseResult } from '../../shared/folder-browse';
import { checkOpenTarget } from '../folder-browse';
import { withoutFallback } from './fallback';
import { nodeExportFs } from './node-fs';
import { withoutExportTmp } from './write';

const sentence = (s: string): string => `${s.charAt(0).toUpperCase()}${s.slice(1)}`;

export async function checkExportTarget(
  path: unknown,
  ctx: { projectDir: string; userDataDir: string },
): Promise<BrowseResult<{ path: string }>> {
  if (typeof path !== 'string' || !isAbsolute(path))
    return { ok: false, reason: 'The folder path must be absolute' };
  const s = await stat(path).catch(() => null);
  let target: string;
  if (s) {
    if (!s.isDirectory()) return { ok: false, reason: 'That is a file, not a folder' };
    const real = await checkOpenTarget(path);
    if (!real.ok) return real;
    target = real.path;
  } else {
    const parent = await checkOpenTarget(dirname(path));
    if (!parent.ok) return parent;
    const problem = folderNameProblem(basename(path));
    if (problem) return { ok: false, reason: problem };
    target = join(parent.path, basename(path));
  }
  // checked on the resolved path: a link into the project is refused too
  const [projectDir, userDataDir] = await Promise.all(
    [ctx.projectDir, ctx.userDataDir].map(async (d) => {
      const r = await checkOpenTarget(d);
      return r.ok ? r.path : d;
    }),
  );
  for (const c of [ctx, { projectDir: projectDir!, userDataDir: userDataDir! }]) {
    const refused = checkExportFolder(target, c);
    if (refused !== null) return { ok: false, reason: sentence(refused) };
  }
  if (s) {
    let files: string[] | null;
    try {
      const listed = await nodeExportFs.listFiles(target, false);
      // the writer's own rule: fallback media and a stopped run's temp folder do not count
      files = listed && withoutFallback(withoutExportTmp(listed));
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : String(e) };
    }
    if (files && files.length > 0 && !files.includes(EXPORT_MANIFEST_FILE))
      return {
        ok: false,
        reason:
          'The folder is not empty and holds no previous export: pick or create an empty folder',
      };
  }
  return { ok: true, path: target };
}
