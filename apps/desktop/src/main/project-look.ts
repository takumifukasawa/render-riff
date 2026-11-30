/**
 * UI06 (decision 0017 addendum): main reads and writes the per-project code overlay look
 * (`settings.look` of `<project>/project.json`, shared/project-look.ts). Read: fresh from the
 * file; any problem reads as Dense. Write: the value is sanitised first (known keys, clamped), the
 * name and the other settings are kept, the file is replaced atomically and serialised with the
 * Rename's writes (`withProjectFileLock`), the same guards as PB07 (project root, size limit).
 */
import { DEFAULT_LOOK, lookOf, sanitizeLook, withLook, type Look } from '../shared/project-look';
import { serializeProjectFile } from '../shared/project';
import { readProject, withProjectFileLock, writeProjectFile } from './project-function-files';

/** The look of the project at `root` (Dense when there is none, or the file is unusable). */
export async function readProjectLook(root: string): Promise<Look> {
  try {
    const r = await readProject(root);
    return r.ok ? lookOf(r.project.settings) : { ...DEFAULT_LOOK };
  } catch {
    return { ...DEFAULT_LOOK };
  }
}

/** Store `raw` (sanitised) as the project's look; the problem when project.json cannot be written. */
export function writeProjectLook(
  root: string,
  raw: unknown,
): Promise<{ look: Look; problem: string | null }> {
  const look = sanitizeLook(raw);
  return withProjectFileLock(async () => {
    try {
      const r = await readProject(root);
      if (!r.ok) return { look, problem: `project.json is unusable (${r.problem})` };
      const text = serializeProjectFile({
        ...r.project,
        settings: withLook(r.project.settings, look),
      });
      await writeProjectFile(root, text);
      return { look, problem: null };
    } catch (e) {
      return { look, problem: e instanceof Error ? e.message : String(e) };
    }
  });
}
