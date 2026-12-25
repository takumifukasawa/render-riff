/**
 * Scene files (SC01, decision 0014 Q19): `<sketch folder>/scenes/<name>.scene.json`, written
 * atomically (temp file + rename, writes to one file serialized by the caller). Reading mirrors
 * the UI layout file (main/ui-layout-file.ts): the size is checked on disk first; a missing file
 * is created with the default scene; a corrupt, foreign or oversized file is first
 * copied to `<file>.bad` (the next autosave replaces the file itself) and the editor starts from
 * the scene the output last rendered (last-good.json, when it has a scene of that name), else
 * from the default scene (SC05: not an empty one, which would turn the grid, capture and
 * particles off).
 * R411: a file that could not be *read* (EACCES, EBUSY / EPERM of a lock on Windows, EMFILE,
 * EIO...) may be fine, and a bad file whose `.bad` copy could not be made is the only copy: both
 * come back as origin `unreadable` (same substitute scene), which the editor shows with an error
 * and never saves over (scene-boot.ts). DA1: so do a file of a newer version (a newer RenderRiff can
 * still read it) and an older one that was migrated but not copied to `<file>.v<n>` first.
 */
import { constants as fsConstants } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  DEFAULT_SCENE_NAME,
  MAX_SCENE_FILE_BYTES,
  SCENES_DIR,
  SCENE_FILE_SUFFIX,
  SCENE_FILE_VERSION,
  SCENE_VERSION,
  defaultScene,
  isSceneName,
  parseSceneFile,
  sceneFileName,
  serializeSceneFile,
  type Scene,
  type SceneMigrationInput,
} from '@render-riff/scene';
import './scene-registry'; // V6R01: the built-in extensions' scene types
import type { SceneLoadResult } from '../shared/preload-api';
import { projectPath } from './project-root';
import { copyBackupNoLinks } from './safe-backup';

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

/** The version of a scene file text this build is too old for, or null. */
function newerVersionOf(text: string): number | null {
  try {
    const raw = JSON.parse(text) as { version?: unknown; scene?: { version?: unknown } | null };
    if (typeof raw.version === 'number' && raw.version > SCENE_FILE_VERSION) return raw.version;
    const v = raw.scene?.version;
    return typeof v === 'number' && v > SCENE_VERSION ? v : null;
  } catch {
    return null;
  }
}

export async function readSceneFile(
  path: string,
  name: string,
  lastGood: () => Promise<Scene | null>,
  log: (msg: string) => void = (m) => console.log(m),
  /** P401: what migrating an older file needs (the last-good post values). */
  migration: () => Promise<SceneMigrationInput> = () => Promise.resolve({}),
  /** SV1: the text the file holds, once it was read (or created). */
  seen: (text: string) => void = () => {},
): Promise<SceneLoadResult> {
  /** `readable`: the content was read and is bad (a `.bad` copy is made); else it was not read. */
  const fallback = async (problem: string, readable: boolean): Promise<SceneLoadResult> => {
    const to = sceneBackupPath(path);
    let kept = readable ? `kept a copy at ${to}` : 'the file is kept as it is, not saved over';
    let keep = !readable;
    if (readable) {
      try {
        await copyBackupNoLinks(path, to);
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
    seen(text);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      const scene = defaultScene();
      seen(await writeSceneFile(path, scene));
      return { name, scene, origin: 'created' };
    }
    return fallback(`could not be read (${String(e)})`, false);
  }
  const file = sceneFileName(name);
  let r = parseSceneFile(text, {}, file);
  // P401: an older file is parsed again with what its migration needs (read only then)
  if (r.ok && r.migratedFrom !== undefined)
    r = parseSceneFile(text, await migration().catch(() => ({})), file);
  if (!r.ok) {
    const newer = newerVersionOf(text);
    if (newer === null) return fallback(`is unusable: ${r.problem}`, true);
    return fallback(
      `was made by a newer version of the app (version ${newer}): open it with a newer RenderRiff (${r.problem})`,
      false,
    );
  }
  if (r.migratedFrom === undefined) return { name, scene: r.scene, origin: 'file' };
  // A401: an older version, migrated; the editor saves it back as the current version, so keep
  // the old file next to it first (never replaced: the first copy is the original)
  const keep = `${path}.v${r.migratedFrom}`;
  try {
    await copyFile(path, keep, fsConstants.COPYFILE_EXCL);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') {
      const problem = `is version ${r.migratedFrom} and no copy of it could be made (${String(e)})`;
      log(`[scene] scene file ${path} ${problem}: migrated, the file is not saved over`);
      return { name, scene: r.scene, origin: 'unreadable', problem };
    }
  }
  log(
    `[scene] scene file ${path} is version ${r.migratedFrom}: migrated (old file kept at ${keep})`,
  );
  return { name, scene: r.scene, origin: 'file', migratedFrom: r.migratedFrom };
}

let tmpSeq = 0;

/** The text of a scene's file; throws when it would be too large to be read again. */
export function sceneFileText(scene: Scene): string {
  const text = serializeSceneFile(scene);
  if (Buffer.byteLength(text, 'utf8') > MAX_SCENE_FILE_BYTES)
    throw new Error(`scene too large to save (limit ${MAX_SCENE_FILE_BYTES} bytes)`);
  return text;
}

/** Resolves to the text written. */
export async function writeSceneFile(path: string, scene: Scene): Promise<string> {
  const text = sceneFileText(scene);
  await writeSceneText(path, text);
  return text;
}

export async function writeSceneText(path: string, text: string): Promise<void> {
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

/**
 * PB03: the scene names of a project (`scenes/<name>.scene.json` files with a valid name), `main`
 * first, the rest by name. A missing `scenes/` folder lists nothing.
 */
export async function listSceneNames(root: string): Promise<string[]> {
  const dir = projectPath(root, SCENES_DIR);
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const names = entries
    .filter((e) => e.isFile() && e.name.endsWith(SCENE_FILE_SUFFIX))
    .map((e) => e.name.slice(0, -SCENE_FILE_SUFFIX.length))
    .filter((n) => isSceneName(n))
    .sort((a, b) => a.localeCompare(b));
  return names.includes(DEFAULT_SCENE_NAME)
    ? [DEFAULT_SCENE_NAME, ...names.filter((n) => n !== DEFAULT_SCENE_NAME)]
    : names;
}

export type OpenSceneChoice = { name: string; problem?: string };

/**
 * PB03: the scene a project opens on: the remembered one while its file exists, else `main`
 * (with the reason, for the Console). `main` itself is created on load when missing (SC02).
 */
export async function resolveOpenScene(
  root: string,
  remembered: string | null,
): Promise<OpenSceneChoice> {
  if (remembered === null || remembered === DEFAULT_SCENE_NAME || !isSceneName(remembered))
    return { name: DEFAULT_SCENE_NAME };
  const found = await stat(scenePath(root, remembered)).catch(() => null);
  if (found?.isFile()) return { name: remembered };
  return {
    name: DEFAULT_SCENE_NAME,
    problem: `scene file ${sceneFileName(remembered)} is missing: opened ${sceneFileName(DEFAULT_SCENE_NAME)}`,
  };
}

/** PB03 New Scene: `scenes/<name>.scene.json` with the default scene; an existing file is refused. */
export async function createSceneFile(root: string, name: string): Promise<void> {
  if (!isSceneName(name)) throw new Error(`invalid scene name: ${String(name)}`);
  const path = scenePath(root, name);
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(path, serializeSceneFile(defaultScene()), { encoding: 'utf8', flag: 'wx' });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST')
      throw new Error(`a scene named ${name} already exists`, { cause: e });
    throw e;
  }
}
