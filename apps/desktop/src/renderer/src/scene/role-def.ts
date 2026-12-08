/**
 * V602 (decision 0024 A "Removing the actor reads"): the app's reads of an entity's role that need
 * more than `roleOf` gives: the registry entry of the role and its sub-type. Pure.
 */
import { actorTypeDef, roleOf, type Entity, type SceneRegistry } from '@render-riff/scene';

/** v5: an Empty is the registered actor type `empty` (V604 replaces it with the merged registry). */
const EMPTY_TYPE = 'empty';

/** The type id of `e`'s role, known or Missing (an Empty: `empty`). */
export function roleTypeId(e: Entity): string {
  const role = roleOf(e);
  return role.kind === 'empty' ? EMPTY_TYPE : role.type;
}

/** The registry entry of `e`'s role (an Empty's too); undefined when the type is Missing in `r`. */
export function roleTypeDef(r: SceneRegistry, e: Entity): ReturnType<typeof actorTypeDef> {
  return actorTypeDef(r, roleTypeId(e));
}

/** The sub-type of `e`'s role (light `directional`), or undefined. */
export function roleSub(e: Entity): string | undefined {
  const role = roleOf(e);
  return role.kind === 'primary' ? role.sub : undefined;
}
