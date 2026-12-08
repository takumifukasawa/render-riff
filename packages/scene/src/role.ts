/**
 * V601 (decision 0024 A "Removing the actor reads"): the one place that knows where an entity's
 * role and its data are stored. Scene version 5 keeps them in `entity.actor`; version 6 moves them
 * to the primary component. Code outside the storage itself (migration, validation, file key
 * order, the override patch) reads the role only through these functions, so the v6 switch
 * changes this file instead of every reader.
 */
import type { SceneRegistry } from './registry';
import type { ActorDataMap, Entity, JsonObject, Scene } from './types';

/** v5: the actor type of an entity without a role (a group / pivot). */
const EMPTY_TYPE = 'empty';

/**
 * An entity's role: none (`empty`), a type this build does not know (`missing`, kept as-is), or a
 * known primary type with its optional sub-type (light `directional`).
 */
export type EntityRole =
  | { kind: 'empty' }
  | { kind: 'missing'; type: string }
  | { kind: 'primary'; type: string; sub?: string };

/**
 * The role of `entity`. With `registry`, a type it does not know is `missing`; without one, every
 * type counts as known (pass the registry wherever Missing matters, e.g. the app's
 * `sceneRegistry`).
 */
export function roleOf(entity: Entity, registry?: SceneRegistry): EntityRole {
  const { type, sub } = entity.actor;
  if (type === EMPTY_TYPE) return { kind: 'empty' };
  if (registry && !registry.actors.has(type)) return { kind: 'missing', type };
  return sub === undefined ? { kind: 'primary', type } : { kind: 'primary', type, sub };
}

/** The primary type id of `entity` (known or Missing), or undefined for an Empty. */
export function primaryType(entity: Entity): string | undefined {
  const role = roleOf(entity);
  return role.kind === 'empty' ? undefined : role.type;
}

type PrimaryDataOf<K extends string> = K extends keyof ActorDataMap ? ActorDataMap[K] : JsonObject;

/**
 * The data object of `entity`'s role (the stored object itself, not a copy), or undefined for an
 * Empty. With `type`: only when the primary is of that type (typed for the core types).
 */
export function primaryData(entity: Entity): JsonObject | undefined;
export function primaryData<K extends string>(
  entity: Entity,
  type: K,
): PrimaryDataOf<K> | undefined;
export function primaryData(entity: Entity, type?: string): JsonObject | undefined {
  const t = primaryType(entity);
  if (t === undefined || (type !== undefined && t !== type)) return undefined;
  return entity.actor.data;
}

/**
 * The op / override path to `keys` inside `entity`'s role data (v5: `['actor', 'data', ...keys]`;
 * v6: `['components', <primary id>, 'data', ...keys]`).
 */
export function primaryDataPath(_entity: Entity, ...keys: string[]): string[] {
  return ['actor', 'data', ...keys];
}

/** Every entity whose primary is of `type`, with its data and sub-type, in scene order. */
export function findByPrimary<K extends string>(
  scene: Scene,
  type: K,
): { entity: Entity; data: PrimaryDataOf<K>; sub: string | undefined }[] {
  const out: { entity: Entity; data: PrimaryDataOf<K>; sub: string | undefined }[] = [];
  for (const entity of scene.entities) {
    const role = roleOf(entity);
    if (role.kind !== 'empty' && role.type === type)
      out.push({
        entity,
        data: entity.actor.data as unknown as PrimaryDataOf<K>,
        sub: role.kind === 'primary' ? role.sub : undefined,
      });
  }
  return out;
}
