/**
 * Scene files (decision 0014 Q19): `scenes/<name>.scene.json` in the sketch folder, independent
 * of any set list. Versioned envelope around the scene state:
 *
 *   { "kind": "render-riff.scene", "version": 1, "scene": { "version": 1, "entities": [...] } }
 *
 * `version` is the envelope's (how the file is laid out), `scene.version` the state's. A401:
 * both are 2 (actors, decision 0015); C401: the state is 3 (cameras), the envelope stays 2; P401:
 * the state is 4 (Post Process Volume). Older
 * states (envelope 1 + scene 1, scene 2) are read and migrated (`readScene`, `migratedFrom`) and
 * written back as the current version by the next save. A file of a
 * newer envelope / scene version, a foreign / corrupt file or a scene that does not validate is a
 * `problem` (the caller keeps a `.bad` copy and starts from last-good / empty). Pure: no fs.
 */
import type { SceneMigrationInput } from './migrate';
import type { Scene } from './types';
import { isPlainObject, readScene } from './validate';

export const SCENE_FILE_KIND = 'render-riff.scene';
export const SCENE_FILE_VERSION = 2;
/** The scene every sketch folder starts with (created when missing). */
export const DEFAULT_SCENE_NAME = 'main';
/** The scenes directory inside the sketch folder. */
export const SCENES_DIR = 'scenes';
export const SCENE_FILE_SUFFIX = '.scene.json';
/** Largest scene file read or written, in UTF-8 bytes. */
export const MAX_SCENE_FILE_BYTES = 4 * 1024 * 1024;
const SCENE_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;

export interface SceneFile {
  kind: typeof SCENE_FILE_KIND;
  version: typeof SCENE_FILE_VERSION;
  scene: Scene;
}

export function isSceneName(name: unknown): name is string {
  return typeof name === 'string' && SCENE_NAME_RE.test(name);
}

/** `scenes/<name>.scene.json` (relative to the sketch folder). Throws on an invalid name. */
export function sceneFileName(name: string): string {
  if (!isSceneName(name)) throw new Error(`invalid scene name: ${String(name)}`);
  return `${SCENES_DIR}/${name}${SCENE_FILE_SUFFIX}`;
}

/** Pretty-printed (diff-friendly) file text, newline-terminated. */
export function serializeSceneFile(scene: Scene): string {
  const file: SceneFile = { kind: SCENE_FILE_KIND, version: SCENE_FILE_VERSION, scene };
  return `${JSON.stringify(file, null, 2)}\n`;
}

export type SceneFileParse =
  { ok: true; scene: Scene; migratedFrom?: number } | { ok: false; problem: string };

/** `input`: what a migration of an older file needs (P401: the last-good post values). */
export function parseSceneFile(text: string, input: SceneMigrationInput = {}): SceneFileParse {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, problem: 'not JSON' };
  }
  if (!isPlainObject(raw) || raw['kind'] !== SCENE_FILE_KIND)
    return { ok: false, problem: 'not a scene file' };
  const v = raw['version'];
  if (typeof v === 'number' && v > SCENE_FILE_VERSION)
    return {
      ok: false,
      problem: `newer file version ${v} (this build reads ${SCENE_FILE_VERSION})`,
    };
  if (v !== 1 && v !== SCENE_FILE_VERSION)
    return { ok: false, problem: `unknown file version ${String(v)}` };
  const r = readScene(raw['scene'], undefined, input);
  if (!r.ok) return { ok: false, problem: `invalid scene: ${r.problem}` };
  return r.migratedFrom === undefined
    ? { ok: true, scene: r.scene }
    : { ok: true, scene: r.scene, migratedFrom: r.migratedFrom };
}
