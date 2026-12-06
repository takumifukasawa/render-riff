/**
 * SA01 (decision 0022 A): helpers over an entity's component list (`Entity.components`, a flat
 * list of `{id, type, data}` items, several of one type allowed) and its component ids.
 *
 * Ids are unique within an entity. A component added by the user / an AI gets a fresh random id
 * (`newComponentId`, the same form as the editor's entity ids: a prefix + 10 base-36 chars); a
 * migrated or default component gets a deterministic one (`componentIdFor`: `c-<type>`, made unique
 * within the entity), as the migrations derive entity ids (`<id>-<type>`), so the same file always
 * reads to the same scene.
 */
import { MAX_SCENE_ID_LEN } from './checks';
import type { ComponentDataMap, ComponentItem, Entity, JsonObject } from './types';

/** A component item of type `K` (typed data for the core component types). */
export type ComponentOf<K extends string> = {
  id: string;
  type: K;
  data: K extends keyof ComponentDataMap ? ComponentDataMap[K] : JsonObject;
};

/** The first component of `type` on `e` (list order), or undefined. */
export function findComponent<K extends string>(
  e: Pick<Entity, 'components'>,
  type: K,
): ComponentOf<K> | undefined {
  return e.components.find((c) => c.type === type) as unknown as ComponentOf<K> | undefined;
}

/** Every component of `type` on `e`, in list order. */
export function componentsOfType<K extends string>(
  e: Pick<Entity, 'components'>,
  type: K,
): ComponentOf<K>[] {
  return e.components.filter((c) => c.type === type) as unknown as ComponentOf<K>[];
}

/** `e` carries at least one component of `type`. */
export const hasComponent = (e: Pick<Entity, 'components'>, type: string): boolean =>
  e.components.some((c) => c.type === type);

/** The component with id `id` on `e`, or undefined. */
export const componentById = (
  e: Pick<Entity, 'components'>,
  id: string,
): ComponentItem | undefined => e.components.find((c) => c.id === id);

/** The ids taken on `e` (for `newComponentId` / `componentIdFor`). */
export const takenComponentIds =
  (e: Pick<Entity, 'components'>) =>
  (id: string): boolean =>
    e.components.some((c) => c.id === id);

/** A fresh component id (`c-` + 10 base-36 chars) that `taken` does not hold. */
export function newComponentId(
  taken: (id: string) => boolean,
  random: () => number = Math.random,
): string {
  for (;;) {
    let s = 'c-';
    for (let i = 0; i < 10; i++) s += Math.floor(random() * 36).toString(36);
    if (!taken(s)) return s;
  }
}

/** The deterministic id of a migrated / default component: `c-<type>`, then `-2`, `-3`... */
export function componentIdFor(type: string, taken: (id: string) => boolean): string {
  const base = `c-${type}`.slice(0, MAX_SCENE_ID_LEN - 4);
  let id = base;
  for (let n = 2; taken(id); n++) id = `${base}-${n}`;
  return id;
}

/** Component items from `{type: data}` pairs, in order, with deterministic ids. */
export function componentList(...pairs: (readonly [string, JsonObject])[]): ComponentItem[] {
  const out: ComponentItem[] = [];
  for (const [type, data] of pairs)
    out.push({ id: componentIdFor(type, (x) => out.some((c) => c.id === x)), type, data });
  return out;
}
