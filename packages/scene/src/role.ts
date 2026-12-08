/**
 * V601 / V604 (decision 0024 A): the one place that knows where an entity's role and its data are
 * stored. Scene version 6: the role is the entity's PRIMARY component, its first component whose
 * type is a registered primary type (`registry.ts`); the role's data is that component's data, its
 * kind (Light `point`) the data's `kind`. Code outside the storage itself (migration, validation,
 * file key order, the override patch) reads the role only through these functions.
 *
 * Every function takes the registry that says which types are primary (default: the app-wide
 * `sceneRegistry`, which holds the core types and what the app's extensions registered).
 */
import { sceneRegistry, type SceneRegistry } from './registry';
import type { PrimaryDataMap, ComponentItem, Entity, JsonObject, Scene } from './types';

/**
 * An entity's role: none (an Empty: no primary component), unknown (`missing`: no registered
 * primary but a component whose type is not loaded; `type` / `id` name that component), or a
 * known primary type (`id` = the primary component's id) with its optional kind (`sub`, the
 * component's `data.kind`: light `directional`).
 */
export type EntityRole =
  | { kind: 'empty' }
  | { kind: 'missing'; type: string; id: string }
  | { kind: 'primary'; type: string; id: string; sub?: string };

/** The primary component of `entity` (its first component of a registered primary type), or undefined. */
export function primaryComponent(
  entity: Pick<Entity, 'components'>,
  registry: SceneRegistry = sceneRegistry,
): ComponentItem | undefined {
  return entity.components.find((c) => registry.components.get(c.type)?.primary === true);
}

/** The role of `entity` (see `EntityRole`). */
export function roleOf(entity: Entity, registry: SceneRegistry = sceneRegistry): EntityRole {
  const c = primaryComponent(entity, registry);
  if (c) {
    const def = registry.components.get(c.type)!;
    const k = def.kinds.length > 0 ? c.data['kind'] : undefined;
    return typeof k === 'string'
      ? { kind: 'primary', type: c.type, id: c.id, sub: k }
      : { kind: 'primary', type: c.type, id: c.id };
  }
  const missing = entity.components.find((x) => !registry.components.has(x.type));
  return missing ? { kind: 'missing', type: missing.type, id: missing.id } : { kind: 'empty' };
}

/** The primary type id of `entity` (known, or the Missing component's type), or undefined for an Empty. */
export function primaryType(
  entity: Entity,
  registry: SceneRegistry = sceneRegistry,
): string | undefined {
  const role = roleOf(entity, registry);
  return role.kind === 'empty' ? undefined : role.type;
}

type PrimaryDataOf<K extends string> = K extends keyof PrimaryDataMap
  ? PrimaryDataMap[K]
  : JsonObject;

/**
 * The data object of `entity`'s role (the stored object itself, not a copy), or undefined for an
 * Empty (a Missing role: the Missing component's data). With `type`: only when the primary is of
 * that type (typed for the core types).
 */
export function primaryData(entity: Entity): JsonObject | undefined;
export function primaryData<K extends string>(
  entity: Entity,
  type: K,
  registry?: SceneRegistry,
): PrimaryDataOf<K> | undefined;
export function primaryData(
  entity: Entity,
  type?: string,
  registry: SceneRegistry = sceneRegistry,
): JsonObject | undefined {
  const role = roleOf(entity, registry);
  if (role.kind === 'empty' || (type !== undefined && role.type !== type)) return undefined;
  return entity.components.find((c) => c.id === role.id)?.data;
}

/**
 * The op / override path to `keys` inside `entity`'s role data:
 * `['components', <primary id>, 'data', ...keys]`. Throws for an Empty (no role data).
 */
export function primaryDataPath(entity: Entity, ...keys: string[]): string[] {
  const role = roleOf(entity);
  if (role.kind === 'empty') throw new Error(`entity ${entity.id} has no primary component`);
  return ['components', role.id, 'data', ...keys];
}

/** Every entity whose primary is of `type`, with its data and kind, in scene order. */
export function findByPrimary<K extends string>(
  scene: Scene,
  type: K,
  registry: SceneRegistry = sceneRegistry,
): { entity: Entity; data: PrimaryDataOf<K>; sub: string | undefined }[] {
  const out: { entity: Entity; data: PrimaryDataOf<K>; sub: string | undefined }[] = [];
  for (const entity of scene.entities) {
    const role = roleOf(entity, registry);
    if (role.kind !== 'empty' && role.type === type)
      out.push({
        entity,
        data: entity.components.find((c) => c.id === role.id)!.data as unknown as PrimaryDataOf<K>,
        sub: role.kind === 'primary' ? role.sub : undefined,
      });
  }
  return out;
}
