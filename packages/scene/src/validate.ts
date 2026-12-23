/**
 * Scene validation (decision 0014): the shape of every entity, unique ids, parents that exist, no
 * parent cycles. Used on load (a bad file is kept aside and not trusted) and by every edit op (an
 * op whose result would not validate is refused), so a scene held by the editor or the output
 * window always passes. V604 (decision 0024 A): an entity is a transform + components; a registered
 * component's data (its kind, the generic `enabled` flag, the type's fields) is checked by its
 * registry entry (core.ts, R411: every field a renderer reads; extra keys stay allowed as plain
 * JSON), its required components must be present, and an entity holds at most one registered
 * primary component. A component the registry does not know (Missing, decision 0015) is only
 * checked to be plain JSON: it is kept as-is.
 */
import {
  finiteTuple,
  isId,
  isJson,
  isPlainObject,
  MAX_SCENE_ID_LEN,
  MAX_SCENE_NAME_LEN,
} from './checks';
import { sceneRegistry } from './core';
import { materialFilesProblem } from './material-ref';
import { migrateScene, type SceneMigrationInput } from './migrate';
import { componentDataProblem, type SceneRegistry } from './registry';
import { primaryComponent } from './role';
import { rotationProblem } from './rotation';
import { MAX_SDF_MAP_FILES, SCENE_VERSION, type Entity, type Scene } from './types';

export { isJson, isPlainObject, MAX_SCENE_ID_LEN, MAX_SCENE_NAME_LEN };

/** Most entities a scene (one layer) may hold. */
export const MAX_SCENE_ENTITIES = 10_000;

export type SceneValidation = { ok: true; scene: Scene } | { ok: false; problem: string };

const ENTITY_KEYS: ReadonlySet<string> = new Set([
  'id',
  'name',
  'parent',
  'transform',
  'components',
  'source',
]);

/** V604: the error that names the v6 form, for a path / entity / patch that uses `actor`. */
export const ACTOR_GONE = 'use components.<id>.data...; the role is the primary component';

/** Why `raw` is not an entity (shape only: no id uniqueness or parent checks), or null. */
export function entityProblem(
  raw: unknown,
  registry: SceneRegistry = sceneRegistry,
): string | null {
  if (!isPlainObject(raw)) return 'entity is not an object';
  const e = raw;
  if (!isId(e['id']))
    return 'entity id must be a non-empty string up to 128 chars (not __proto__ / constructor / prototype)';
  const at = `entity ${e['id']}`;
  if ('actor' in e) return `${at}: actor: ${ACTOR_GONE}`;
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
  const rp = rotationProblem(t['r']);
  if (rp) return `${at}: transform.r: ${rp}`;
  if (!finiteTuple(t['s'], 3)) return `${at}: transform.s must be 3 finite numbers`;
  const c = e['components'];
  return (
    componentsProblem(at, c, registry) ?? primaryProblem(at, c as Entity['components'], registry)
  );
}

const COMPONENT_KEYS: ReadonlySet<string> = new Set(['id', 'type', 'data']);

/**
 * SA01: the component list: items `{id, type, data}`, ids unique within the entity, data plain
 * JSON (and valid for a registered type, with its required components present).
 */
function componentsProblem(at: string, c: unknown, registry: SceneRegistry): string | null {
  if (!Array.isArray(c)) return `${at}: components must be an array of {id, type, data}`;
  const ids = new Set<string>();
  for (const item of c) {
    if (!isPlainObject(item)) return `${at}: a component must be an object {id, type, data}`;
    if (!isId(item['id']))
      return `${at}: component id must be a non-empty string up to 128 chars (not __proto__ / constructor / prototype)`;
    const id = item['id'];
    for (const k of Object.keys(item))
      if (!COMPONENT_KEYS.has(k)) return `${at}: unknown component key ${k} (component ${id})`;
    if (ids.has(id)) return `${at}: duplicate component id ${id}`;
    ids.add(id);
    const type = item['type'];
    if (!isId(type)) return `${at}: component ${id}: type must be a non-empty string`;
    const v = item['data'];
    if (!isPlainObject(v)) return `${at}: component ${type} data must be an object`;
    if (!isJson(v, 0)) return `${at}: component ${type} data must be plain JSON`;
    const def = registry.components.get(type);
    const p = def ? componentDataProblem(def, v) : null;
    if (p) return `${at}: ${p}`;
  }
  for (const item of c as Entity['components'])
    for (const req of registry.components.get(item.type)?.requires ?? [])
      if (!c.some((x: Entity['components'][number]) => x.type === req))
        return `${at}: ${item.type} requires component ${req}`;
  return null;
}

/**
 * V604 (decision 0024 A): at most one registered primary component per entity (the renderer,
 * Camera Live and the icon assume one role). Two can meet only when a Missing type's extension
 * loads: the message names both.
 */
function primaryProblem(
  at: string,
  c: Entity['components'],
  registry: SceneRegistry,
): string | null {
  const primaries = c.filter((x) => registry.components.get(x.type)?.primary === true);
  if (primaries.length < 2) return null;
  const [a, b] = primaries as [Entity['components'][number], Entity['components'][number]];
  return `${at}: two primary components ${a.id} (${a.type}) and ${b.id} (${b.type}); an entity has at most one (remove one)`;
}

/**
 * Why `entities` is not a consistent layer, or null: shapes, unique ids (also against
 * `reserved`, the other layer's ids), parents that exist (in this layer), no parent cycles.
 */
export function entitiesProblem(
  entities: readonly unknown[],
  reserved?: (id: string) => boolean,
  registry: SceneRegistry = sceneRegistry,
): string | null {
  if (entities.length > MAX_SCENE_ENTITIES)
    return `too many entities (${entities.length}, limit ${MAX_SCENE_ENTITIES})`;
  const parentOf = new Map<string, string | null>();
  for (const raw of entities) {
    const p = entityProblem(raw, registry);
    if (p) return p;
    const e = raw as Entity;
    if (parentOf.has(e.id) || reserved?.(e.id)) return `duplicate entity id ${e.id}`;
    parentOf.set(e.id, e.parent);
  }
  const files =
    sdfMapFilesProblem(entities as readonly Entity[]) ??
    materialFilesProblem(entities as readonly Entity[]);
  if (files) return files;
  for (const [id, parent] of parentOf) {
    if (parent !== null && !parentOf.has(parent))
      return `entity ${id}: parent ${parent} does not exist`;
  }
  return cycleProblem(parentOf);
}

/**
 * More distinct `sdf.map` files among `entities` (valid entities) than `MAX_SDF_MAP_FILES`
 * (R411), or null. The op applier checks it on an `add` (with the rest of `entitiesProblem`) and,
 * R415, on a `set` that changes a map.
 */
export function sdfMapFilesProblem(entities: readonly Entity[]): string | null {
  const maps = new Set<string>();
  for (const e of entities) {
    const map = sdfMapOf(e);
    if (map === undefined || maps.has(map)) continue;
    maps.add(map);
    if (maps.size > MAX_SDF_MAP_FILES)
      return `entity ${e.id}: too many SDF map files (limit ${MAX_SDF_MAP_FILES} distinct files per scene)`;
  }
  return null;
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

/** The `sdf` primary's map file (undefined for other entities). */
export function sdfMapOf(e: Entity): string | undefined {
  const c = primaryComponent(e);
  return c?.type === 'sdf' ? (c.data['map'] as string | undefined) : undefined;
}

/**
 * Validate an untrusted CURRENT-version scene (IPC payload, port message). Returns the input
 * itself when ok. A stored scene (file, last-good) goes through `readScene`, which migrates first.
 */
export function validateScene(
  raw: unknown,
  registry: SceneRegistry = sceneRegistry,
): SceneValidation {
  if (!isPlainObject(raw)) return { ok: false, problem: 'scene is not an object' };
  if (raw['version'] !== SCENE_VERSION)
    return { ok: false, problem: `unsupported scene version ${String(raw['version'])}` };
  const entities = raw['entities'];
  if (!Array.isArray(entities)) return { ok: false, problem: 'scene.entities must be an array' };
  const problem = entitiesProblem(entities, undefined, registry);
  return problem ? { ok: false, problem } : { ok: true, scene: raw as unknown as Scene };
}

/**
 * A stored scene of any known version (file, last-good mirror): migrated to the current version
 * (`migrate.ts`, pure: the input is not changed), then validated. `migratedFrom` = the version it
 * had when that was older. `input`: what a migration step needs from outside (P401: the post
 * values the app had).
 */
export function readScene(
  raw: unknown,
  registry: SceneRegistry = sceneRegistry,
  input: SceneMigrationInput = {},
): SceneValidation & { migratedFrom?: number } {
  const m = migrateScene(raw, input, registry);
  if (!m.ok) return m;
  const v = validateScene(m.scene, registry);
  return v.ok && m.from !== SCENE_VERSION ? { ...v, migratedFrom: m.from } : v;
}

export function emptyScene(): Scene {
  return { version: SCENE_VERSION, entities: [] };
}
