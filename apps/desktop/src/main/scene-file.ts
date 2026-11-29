/**
 * Scene files (SC01, decision 0014 Q19): `<sketch folder>/scenes/<name>.scene.json`, written
 * atomically (temp file + rename, writes to one file serialized by the caller). Reading mirrors
 * the UI layout file (main/ui-layout-file.ts): the size is checked on disk first; a missing file
 * is created with the default scene; a corrupt, foreign, newer-version or oversized file is first
 * copied to `<file>.bad` (the next autosave replaces the file itself) and the editor starts from
 * the scene the output last rendered (last-good.json, when it has a scene of that name), else
 * from the default scene (SC05: not an empty one, which would turn the grid, capture and
 * particles off).
 * R411: a file that could not be *read* (EACCES, EBUSY / EPERM of a lock on Windows, EMFILE,
 * EIO...) may be fine, and a bad file whose `.bad` copy could not be made is the only copy: both
 * come back as origin `unreadable` (same substitute scene), which the editor shows with an error
 * and never saves over (scene-boot.ts).
 */
import { constants as fsConstants } from 'node:fs';
import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  MAX_SCENE_FILE_BYTES,
  defaultScene,
  parseSceneFile,
  sceneFileName,
  serializeSceneFile,
  type Scene,
  type SceneMigrationInput,
} from '@render-riff/scene';
import type { SceneLoadResult } from '../shared/preload-api';
import { projectPath } from './project-root';

/** `<root>/scenes/<name>.scene.json` (throws on an invalid name). */
export function scenePath(root: string, name: string): string {
  return projectPath(root, ...sceneFileName(name).split('/'));
}

export function sceneBackupPath(path: string): string {
  return `${path}.bad`;
}

/**
 * The default scene of a new sketch folder (SC02): the free particles, the ground grid and the
 * capture source as entities (`@render-riff/scene` `defaultScene`).
 */
export { defaultScene };

export async function readSceneFile(
  path: string,
  name: string,
  lastGood: () => Promise<Scene | null>,
  log: (msg: string) => void = (m) => console.log(m),
  /** P401: what migrating an older file needs (the last-good post values). */
  migration: () => Promise<SceneMigrationInput> = () => Promise.resolve({}),
): Promise<SceneLoadResult> {
  /** `readable`: the content was read and is bad (a `.bad` copy is made); else it was not read. */
  const fallback = async (problem: string, readable: boolean): Promise<SceneLoadResult> => {
    const to = sceneBackupPath(path);
    let kept = readable ? `kept a copy at ${to}` : 'the file is kept as it is, not saved over';
    let keep = !readable;
    if (readable) {
      try {
        await copyFile(path, to);
      } catch (e) {
        kept = `could not keep a copy: ${String(e)}; the file is not saved over`;
        keep = true;
      }
    }
    const good = await lastGood().catch(() => null);
    log(
      `[scene] scene file ${path} ${problem}: starting from ${good ? 'the last-good scene' : 'the default scene'} (${kept})`,
    );
    const scene = good ?? defaultScene();
    if (keep) return { name, scene, origin: 'unreadable', problem };
    return good
      ? { name, scene, origin: 'last-good', problem }
      : { name, scene, origin: 'default', problem };
  };
  let text: string;
  try {
    const { size } = await stat(path);
    if (size > MAX_SCENE_FILE_BYTES)
      return await fallback(`is too large (${size} bytes, limit ${MAX_SCENE_FILE_BYTES})`, true);
    text = await readFile(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      const scene = defaultScene();
      await writeSceneFile(path, scene);
      return { name, scene, origin: 'created' };
    }
    return fallback(`could not be read (${String(e)})`, false);
  }
  let r = parseSceneFile(text);
  // P401: an older file is parsed again with what its migration needs (read only then)
  if (r.ok && r.migratedFrom !== undefined)
    r = parseSceneFile(text, await migration().catch(() => ({})));
  if (!r.ok) return fallback(`is unusable: ${r.problem}`, true);
  if (r.migratedFrom === undefined) return { name, scene: r.scene, origin: 'file' };
  // A401: an older version, migrated; the editor saves it back as the current version, so keep
  // the old file next to it first (never replaced: the first copy is the original)
  const keep = `${path}.v${r.migratedFrom}`;
  await copyFile(path, keep, fsConstants.COPYFILE_EXCL).catch(() => undefined);
  log(
    `[scene] scene file ${path} is version ${r.migratedFrom}: migrated (old file kept at ${keep})`,
  );
  return { name, scene: r.scene, origin: 'file', migratedFrom: r.migratedFrom };
}

let tmpSeq = 0;

export async function writeSceneFile(path: string, scene: Scene): Promise<void> {
  const text = serializeSceneFile(scene);
  if (Buffer.byteLength(text, 'utf8') > MAX_SCENE_FILE_BYTES)
    throw new Error(`scene too large to save (limit ${MAX_SCENE_FILE_BYTES} bytes)`);
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${++tmpSeq}.tmp`;
  try {
    await writeFile(tmp, text, 'utf8');
    await rename(tmp, path);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}
