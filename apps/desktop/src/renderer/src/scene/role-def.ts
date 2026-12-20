/**
 * V602 / V604 (decision 0024 A): the app's reads of an entity's role that need more than
 * `roleOf` gives: the registry entry of the role (its primary component type) and its kind. Pure.
 */
import {
  primaryTypeDef,
  roleOf,
  type ComponentTypeEntry,
  type Entity,
  type SceneRegistry,
} from '@render-riff/scene';

/** The id `roleTypeId` gives an Empty (an entity with no primary component). */
export const EMPTY_ROLE_ID = 'empty';

/** The type id of `e`'s role, known or Missing (an Empty: `empty`). */
export function roleTypeId(e: Entity): string {
  const role = roleOf(e);
  return role.kind === 'empty' ? EMPTY_ROLE_ID : role.type;
}

/** The registry entry of `e`'s primary type; undefined for an Empty or a Missing type in `r`. */
export function roleTypeDef(r: SceneRegistry, e: Entity): ComponentTypeEntry | undefined {
  const role = roleOf(e, r);
  return role.kind === 'primary' ? primaryTypeDef(r, role.type) : undefined;
}

/** The kind of `e`'s role (light `directional`: the primary's `data.kind`), or undefined. */
export function roleSub(e: Entity): string | undefined {
  const role = roleOf(e);
  return role.kind === 'primary' ? role.sub : undefined;
}
