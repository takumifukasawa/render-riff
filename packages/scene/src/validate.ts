/**
 * Minimal scene validation (decision 0014): the shape of every entity, unique ids, parents that
 * exist, no parent cycles. Used on load (a bad file is kept aside and not trusted) and by every
 * edit op (an op whose result would not validate is refused), so a scene held by the editor or the
 * output window always passes. Component contents are checked only where a renderer reads them
 * (`mesh`; SC02: `vfxLane`, `grid`, `captureSource`; T415: `light.castShadows`; T416: `sdf`); the rest is "a plain object". Full validation + migrations stay stage 5 (E2).
 */
import { COMPONENT_TYPES, SCENE_VERSION, isSdfMapFile, type Entity, type Scene } from './types';

/** Most entities a scene (one layer) may hold. */
export const MAX_SCENE_ENTITIES = 10_000;
/** Longest entity id / name / source. */
export const MAX_SCENE_ID_LEN = 128;
export const MAX_SCENE_NAME_LEN = 256;

export type SceneValidation = { ok: true; scene: Scene } | { ok: false; problem: string };

const COMPONENT_SET: ReadonlySet<string> = new Set(COMPONENT_TYPES);
const ENTITY_KEYS: ReadonlySet<string> = new Set([
  'id',
  'name',
  'parent',
  'transform',
  'components',
  'source',
]);

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v) as unknown;
  return proto === Object.prototype || proto === null;
}

/** Plain JSON (objects, arrays, finite numbers, strings, booleans, null), at most 32 levels deep. */
export function isJson(v: unknown, depth = 0): boolean {
  if (depth > 32) return false;
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return true;
  if (typeof v === 'number') return Number.isFinite(v);
  if (Array.isArray(v)) return v.every((x) => isJson(x, depth + 1));
  if (isPlainObject(v)) return Object.values(v).every((x) => isJson(x, depth + 1));
  return false;
}

const finiteTuple = (v: unknown, n: number): boolean =>
  Array.isArray(v) && v.length === n && v.every((x) => typeof x === 'number' && Number.isFinite(x));

const isId = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= MAX_SCENE_ID_LEN;

/** Why `raw` is not an entity (shape only: no id uniqueness or parent checks), or null. */
export function entityProblem(raw: unknown): string | null {
  if (!isPlainObject(raw)) return 'entity is not an object';
  const e = raw;
  if (!isId(e['id'])) return 'entity id must be a non-empty string up to 128 chars';
  const at = `entity ${e['id']}`;
  for (const k of Object.keys(e)) if (!ENTITY_KEYS.has(k)) return `${at}: unknown key ${k}`;
  if (typeof e['name'] !== 'string' || e['name'].length > MAX_SCENE_NAME_LEN)
    return `${at}: name must be a string up to ${MAX_SCENE_NAME_LEN} chars`;
  if (e['parent'] !== null && !isId(e['parent'])) return `${at}: parent must be an id or null`;
  if ('source' in e && (typeof e['source'] !== 'string' || e['source'].length > MAX_SCENE_NAME_LEN))
    return `${at}: source must be a string`;
  const t = e['transform'];
  if (!isPlainObject(t)) return `${at}: transform missing`;
  if (Object.keys(t).length !== 3) return `${at}: transform must be {t, r, s}`;
  if (!finiteTuple(t['t'], 3)) return `${at}: transform.t must be 3 finite numbers`;
  if (!finiteTuple(t['r'], 4)) return `${at}: transform.r must be 4 finite numbers`;
  if (!finiteTuple(t['s'], 3)) return `${at}: transform.s must be 3 finite numbers`;
  const c = e['components'];
  if (!isPlainObject(c)) return `${at}: components must be an object`;
  for (const [type, v] of Object.entries(c)) {
    if (!COMPONENT_SET.has(type)) return `${at}: unknown component type ${type}`;
    if (!isPlainObject(v)) return `${at}: component ${type} must be an object`;
    if (!isJson(v, 0)) return `${at}: component ${type} must be plain JSON`;
  }
  const mesh = c['mesh'];
  if (mesh !== undefined) {
    const m = mesh as Record<string, unknown>;
    if (m['primitive'] !== 'cube') return `${at}: mesh.primitive must be 'cube'`;
    if (!finiteTuple(m['color'], 3)) return `${at}: mesh.color must be 3 finite numbers`;
  }
  return componentFieldsProblem(at, c);
}

/** The renderer-read fields of `vfxLane`, `grid` and `captureSource` (SC02), `light.castShadows` (T415), `sdf` (T416). */
function componentFieldsProblem(at: string, c: Record<string, unknown>): string | null {
  const lane = c['vfxLane'] as Record<string, unknown> | undefined;
  if (lane !== undefined) {
    if (!isId(lane['lane'])) return `${at}: vfxLane.lane must be a non-empty string`;
    if ('enabled' in lane && typeof lane['enabled'] !== 'boolean')
      return `${at}: vfxLane.enabled must be a boolean`;
  }
  const sdf = c['sdf'] as Record<string, unknown> | undefined;
  if (sdf !== undefined) {
    if (!isSdfMapFile(sdf['map'])) return `${at}: sdf.map must be a <name>.glsl file name`;
    const size = sdf['size'];
    if (!finiteTuple(size, 3) || !(size as number[]).every((x) => x > 0))
      return `${at}: sdf.size must be 3 positive numbers`;
    if (!finiteTuple(sdf['color'], 3)) return `${at}: sdf.color must be 3 finite numbers`;
    if ('enabled' in sdf && typeof sdf['enabled'] !== 'boolean')
      return `${at}: sdf.enabled must be a boolean`;
  }
  const light = c['light'] as Record<string, unknown> | undefined;
  if (light !== undefined && 'castShadows' in light && typeof light['castShadows'] !== 'boolean')
    return `${at}: light.castShadows must be a boolean`;
  for (const type of ['grid', 'captureSource'] as const) {
    const v = c[type] as Record<string, unknown> | undefined;
    if (v !== undefined && typeof v['enabled'] !== 'boolean')
      return `${at}: ${type}.enabled must be a boolean`;
  }
  return null;
}

/**
 * Why `entities` is not a consistent layer, or null: shapes, unique ids (also against
 * `reserved`, the other layer's ids), parents that exist (in this layer), no parent cycles.
 */
export function entitiesProblem(
  entities: readonly unknown[],
  reserved?: (id: string) => boolean,
): string | null {
  if (entities.length > MAX_SCENE_ENTITIES)
    return `too many entities (${entities.length}, limit ${MAX_SCENE_ENTITIES})`;
  const parentOf = new Map<string, string | null>();
  for (const raw of entities) {
    const p = entityProblem(raw);
    if (p) return p;
    const e = raw as Entity;
    if (parentOf.has(e.id) || reserved?.(e.id)) return `duplicate entity id ${e.id}`;
    parentOf.set(e.id, e.parent);
  }
  for (const [id, parent] of parentOf) {
    if (parent !== null && !parentOf.has(parent))
      return `entity ${id}: parent ${parent} does not exist`;
  }
  return cycleProblem(parentOf);
}

/** A parent cycle among `parentOf` (every parent known to exist), or null. */
export function cycleProblem(parentOf: ReadonlyMap<string, string | null>): string | null {
  const done = new Set<string>();
  for (const start of parentOf.keys()) {
    const path = new Set<string>();
    let cur: string | null = start;
    while (cur !== null && !done.has(cur)) {
      if (path.has(cur)) return `parent cycle through entity ${cur}`;
      path.add(cur);
      cur = parentOf.get(cur) ?? null;
    }
    for (const id of path) done.add(id);
  }
  return null;
}

/** Validate an untrusted scene (file, IPC payload, message). Returns the input itself when ok. */
export function validateScene(raw: unknown): SceneValidation {
  if (!isPlainObject(raw)) return { ok: false, problem: 'scene is not an object' };
  if (raw['version'] !== SCENE_VERSION)
    return { ok: false, problem: `unsupported scene version ${String(raw['version'])}` };
  const entities = raw['entities'];
  if (!Array.isArray(entities)) return { ok: false, problem: 'scene.entities must be an array' };
  const problem = entitiesProblem(entities);
  return problem ? { ok: false, problem } : { ok: true, scene: raw as unknown as Scene };
}

export function emptyScene(): Scene {
  return { version: SCENE_VERSION, entities: [] };
}
