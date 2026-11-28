/**
 * Scene files (SC01, decision 0014 Q19): `<sketch folder>/scenes/<name>.scene.json`, written
 * atomically (temp file + rename, writes to one file serialized by the caller). Reading mirrors
 * the UI layout file (main/ui-layout-file.ts): the size is checked on disk first; a missing file
 * is created with the default scene; a corrupt, foreign, newer-version or oversized file is first
 * copied to `<file>.bad` (the next autosave replaces the file itself) and the editor starts from
 * the scene the output last rendered (last-good.json, when it has a scene of that name), else
 * from the default scene (SC05: not an empty one, which would turn the grid, capture and
 * particles off).
 */
import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  MAX_SCENE_FILE_BYTES,
  defaultScene,
  parseSceneFile,
  sceneFileName,
  serializeSceneFile,
  type Scene,
} from '@render-riff/scene';
import type { SceneLoadResult } from '../shared/preload-api';

/** `<root>/scenes/<name>.scene.json` (throws on an invalid name). */
export function scenePath(root: string, name: string): string {
  return join(root, ...sceneFileName(name).split('/'));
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
): Promise<SceneLoadResult> {
  const fallback = async (problem: string): Promise<SceneLoadResult> => {
    const to = sceneBackupPath(path);
    let kept = `kept a copy at ${to}`;
    try {
      await copyFile(path, to);
    } catch (e) {
      kept = `could not keep a copy: ${String(e)}`;
    }
    const good = await lastGood().catch(() => null);
    log(
      `[scene] scene file ${path} ${problem}: starting from ${good ? 'the last-good scene' : 'the default scene'} (${kept})`,
    );
    return good
      ? { name, scene: good, origin: 'last-good', problem }
      : { name, scene: defaultScene(), origin: 'default', problem };
  };
  let text: string;
  try {
    const { size } = await stat(path);
    if (size > MAX_SCENE_FILE_BYTES)
      return await fallback(`is too large (${size} bytes, limit ${MAX_SCENE_FILE_BYTES})`);
    text = await readFile(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      const scene = defaultScene();
      await writeSceneFile(path, scene);
      return { name, scene, origin: 'created' };
    }
    return fallback(`could not be read (${String(e)})`);
  }
  const r = parseSceneFile(text);
  return r.ok ? { name, scene: r.scene, origin: 'file' } : fallback(`is unusable: ${r.problem}`);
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
