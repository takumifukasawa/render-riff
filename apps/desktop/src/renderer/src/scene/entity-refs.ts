/**
 * EDITOR window, pure (SC1): the entity ids that component data stores as references, and copying
 * entities so that references inside the copy point to the copy (as Unity does). A reference to an
 * entity that is not copied stays; a string that only looks like an id is never touched, because
 * only the places below are read:
 *
 * - `ref` props of the registered schema (script components; an unregistered type has no schema, so
 *   its data stays as it is);
 * - Follow / Orbit `target`, the camera's `live`, the legacy `output` component's `camera`;
 * - the Timeline Director's `bindings` table (its values, not the binding names).
 *
 * A new component that stores an entity id outside a `ref` prop must be added to `REF_KEYS`.
 */
import {
  CAMERA_ACTOR,
  componentTypeDef,
  FOLLOW_COMPONENT,
  isPlainObject,
  ORBIT_COMPONENT,
  TIMELINE_DIRECTOR_COMPONENT,
  type ComponentItem,
  type Entity,
  type JsonObject,
  type SceneRegistry,
} from '@render-riff/scene';

/** The data keys of the core types that hold one entity id (or null). */
const REF_KEYS: ReadonlyMap<string, readonly string[]> = new Map([
  [FOLLOW_COMPONENT, ['target']],
  [ORBIT_COMPONENT, ['target']],
  [CAMERA_ACTOR, ['live']],
  ['output', ['camera']],
]);

/** In place: `o[key]` = its copy's id, when it names a copied entity. */
function remapKey(o: JsonObject, key: string, ids: ReadonlyMap<string, string>): void {
  const v = Object.hasOwn(o, key) ? o[key] : undefined;
  const to = typeof v === 'string' ? ids.get(v) : undefined;
  if (to !== undefined) o[key] = to;
}

/** In place: the references of one component's data. */
function remapComponentRefs(
  c: ComponentItem,
  ids: ReadonlyMap<string, string>,
  registry: SceneRegistry,
): void {
  for (const key of REF_KEYS.get(c.type) ?? []) remapKey(c.data, key, ids);
  for (const p of componentTypeDef(registry, c.type)?.props ?? [])
    if (p.kind === 'ref') remapKey(c.data, p.key, ids);
  const bindings = c.type === TIMELINE_DIRECTOR_COMPONENT ? c.data['bindings'] : undefined;
  if (isPlainObject(bindings))
    for (const name of Object.keys(bindings)) remapKey(bindings as JsonObject, name, ids);
}

/**
 * A deep copy of `e` with the id `ids` gives it; its parent and its references to entities in
 * `ids` (original id -> copy's id) point to their copies, all others stay.
 */
export function copyEntity(
  e: Entity,
  ids: ReadonlyMap<string, string>,
  registry: SceneRegistry,
): Entity {
  const c = structuredClone(e);
  c.id = ids.get(e.id) ?? e.id;
  if (e.parent !== null) c.parent = ids.get(e.parent) ?? e.parent;
  for (const item of c.components) remapComponentRefs(item, ids, registry);
  return c;
}
