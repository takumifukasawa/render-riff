/**
 * Scene files (decision 0014 Q19): `scenes/<name>.scene.json` in the sketch folder, independent
 * of any set list. Versioned envelope around the scene state:
 *
 *   { "kind": "render-riff.scene", "version": 1, "scene": { "version": 1, "entities": [...] } }
 *
 * `version` is the envelope's (how the file is laid out), `scene.version` the state's. AI06 (decision
 * 0021 H): envelope 3 = the same data as 2 written compactly (every array of numbers on one line,
 * deterministic key order; `serializeSceneFile`); envelope 2 files read as they are (valid JSON of the
 * same shape) and are rewritten as 3 by the next save. A401:
 * both are 2 (actors, decision 0015); C401: the state is 3 (cameras), the envelope stays 2; P401:
 * the state is 4 (Post Process Volume); SA01: the state is 5 (component list); V604: the state is
 * 6 (no actor: the role is the primary component, decision 0024); V605: the state is 7
 * (`transform.r` in Euler degrees, YXZ, decision 0024 B). Older
 * states (envelope 1 + scene 1, scene 2) are read and migrated (`readScene`, `migratedFrom`) and
 * written back as the current version by the next save. A file of a
 * newer envelope / scene version, a foreign / corrupt file or a scene that does not validate is a
 * `problem` (the caller keeps a `.bad` copy and starts from last-good / empty). Pure: no fs.
 */
import { MATERIAL_TEXTURE_SLOTS } from './material-textures';
import { BUILTIN_MATERIAL_VALUES } from './material-values';
import type { SceneMigrationInput } from './migrate';
import type { Scene } from './types';
import { isPlainObject, readScene } from './validate';

export const SCENE_FILE_KIND = 'render-riff.scene';
export const SCENE_FILE_VERSION = 3;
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

/** Key order of the objects a scene file is made of (other keys follow, sorted). */
const KEY_ORDER: Record<string, readonly string[]> = {
  envelope: ['kind', 'version', 'scene'],
  scene: ['version', 'entities'],
  entity: ['id', 'name', 'parent', 'transform', 'components', 'source'],
  transform: ['t', 'r', 's'],
  component: ['id', 'type', 'data'],
  // V604: a component's kind and on / off flag first (the rest of its data sorted)
  data: ['kind', 'enabled'],
  // M2b-1: a material file (material-file.ts)
  material: ['version', 'id', 'shader', 'textures', 'values'],
  materialTextures: MATERIAL_TEXTURE_SLOTS,
  materialValues: BUILTIN_MATERIAL_VALUES,
};
/** The layout role of a child, by parent role + key (`[]` = every element of the array). */
const CHILD_ROLE: Record<string, Record<string, string>> = {
  envelope: { scene: 'scene' },
  scene: { entities: 'entity' },
  entity: { transform: 'transform', components: 'component' },
  component: { data: 'data' },
  material: { textures: 'materialTextures', values: 'materialValues' },
};

const isNumberArray = (v: unknown[]): v is number[] => v.every((x) => typeof x === 'number');

/**
 * JSON text in the scene file layout: 2-space indent, an array of numbers (transform t / r / s,
 * colours, vectors) on one line, object keys in the fixed order of `KEY_ORDER` (the rest sorted),
 * so the same scene is always the same bytes. Material files use it too.
 */
export function layoutJson(value: unknown, role: string | undefined, pad: string): string {
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    if (isNumberArray(value)) return `[${value.map((n) => JSON.stringify(n)).join(', ')}]`;
    const inner = `${pad}  `;
    const items = value.map((x) => `${inner}${layoutJson(x, role, inner)}`);
    return `[\n${items.join(',\n')}\n${pad}]`;
  }
  if (typeof value !== 'object' || value === null) return JSON.stringify(value) ?? 'null';
  const order = (role !== undefined ? KEY_ORDER[role] : undefined) ?? [];
  const keys = Object.keys(value).filter(
    (k) => (value as Record<string, unknown>)[k] !== undefined,
  );
  const rank = (k: string): number => {
    const i = order.indexOf(k);
    return i < 0 ? order.length : i;
  };
  keys.sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));
  if (keys.length === 0) return '{}';
  const inner = `${pad}  `;
  const lines = keys.map((k) => {
    const child = layoutJson(
      (value as Record<string, unknown>)[k],
      role !== undefined ? CHILD_ROLE[role]?.[k] : undefined,
      inner,
    );
    return `${inner}${JSON.stringify(k)}: ${child}`;
  });
  return `{\n${lines.join(',\n')}\n${pad}}`;
}

/** The file text (layout above), newline-terminated. */
export function serializeSceneFile(scene: Scene): string {
  const file: SceneFile = { kind: SCENE_FILE_KIND, version: SCENE_FILE_VERSION, scene };
  return `${layoutJson(file, 'envelope', '')}\n`;
}

export type SceneFileParse =
  { ok: true; scene: Scene; migratedFrom?: number } | { ok: false; problem: string };

/**
 * Where in the file a validation problem is: the JSON path (`$.scene.entities[3].transform.t`).
 * The validators word their problems as `entity <id>: <field...> ...`; the path is derived from
 * that (entity index by id, then the field), so every message names a place.
 */
export function problemPath(raw: unknown, problem: string): string {
  const entities =
    isPlainObject(raw) && isPlainObject(raw['scene']) ? raw['scene']['entities'] : undefined;
  const m = /^entity (.+?): (.*)$/s.exec(problem);
  if (!m || !Array.isArray(entities)) return '$.scene.entities';
  const i = entities.findIndex((e) => isPlainObject(e) && e['id'] === m[1]);
  if (i < 0) return '$.scene.entities';
  const at = `$.scene.entities[${i}]`;
  const e = entities[i] as Record<string, unknown>;
  const rest = m[2]!;
  const comps: unknown[] = Array.isArray(e['components']) ? e['components'] : [];
  const compAt = (key: 'type' | 'id', v: string | undefined): number =>
    comps.findIndex((c) => isPlainObject(c) && c[key] === v);
  const head = /^(?:component )?([A-Za-z0-9_-]+)(?:\.([A-Za-z0-9_]+))?/.exec(rest);
  if (!head) return at;
  const [, a, b] = head;
  if (a === 'transform') return b ? `${at}.transform.${b}` : `${at}.transform`;
  if (a === 'actor') return `${at}.actor`; // V604: the v5 field (refused with the new form)
  if (a === 'name' || a === 'parent' || a === 'source' || a === 'id') return `${at}.${a}`;
  if (a === 'components') return `${at}.components`;
  const byType = compAt('type', a);
  if (byType >= 0) return `${at}.components[${byType}]${b ? `.data.${b}` : ''}`;
  const byId = compAt('id', a);
  if (byId >= 0) return `${at}.components[${byId}]`;
  return at;
}

/**
 * `input`: what a migration of an older file needs (P401: the last-good post values). `file`:
 * the file's name (e.g. `scenes/main.scene.json`), put in front of every problem; each problem
 * also carries the JSON path it is about.
 */
export function parseSceneFile(
  text: string,
  input: SceneMigrationInput = {},
  file?: string,
): SceneFileParse {
  const fail = (path: string, msg: string): SceneFileParse => ({
    ok: false,
    problem: `${file === undefined ? '' : `${file}: `}${path}: ${msg}`,
  });
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return fail('$', `not JSON (${e instanceof Error ? e.message : String(e)})`);
  }
  if (!isPlainObject(raw) || raw['kind'] !== SCENE_FILE_KIND)
    return fail(isPlainObject(raw) ? '$.kind' : '$', 'not a scene file');
  const v = raw['version'];
  if (typeof v === 'number' && v > SCENE_FILE_VERSION)
    return fail('$.version', `newer file version ${v} (this build reads ${SCENE_FILE_VERSION})`);
  if (v !== 1 && v !== 2 && v !== SCENE_FILE_VERSION)
    return fail('$.version', `unknown file version ${String(v)}`);
  const r = readScene(raw['scene'], undefined, input);
  if (!r.ok) {
    const path = r.problem.startsWith('entity ')
      ? problemPath(raw, r.problem)
      : r.problem.includes('version')
        ? '$.scene.version'
        : '$.scene';
    return fail(path, `invalid scene: ${r.problem}`);
  }
  return r.migratedFrom === undefined
    ? { ok: true, scene: r.scene }
    : { ok: true, scene: r.scene, migratedFrom: r.migratedFrom };
}
