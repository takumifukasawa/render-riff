/**
 * SB03 (decision 0022 C / E): the project's script component types in a scene registry. The output
 * window loads `scripts/**` as the `project` module and sends each component type's props schema
 * (`propsMeta`) in `scripts.state`; both windows register those types here (owner `project`), so
 * they are not Missing: validation and the op applier check their data against the schema, the
 * inspector draws their props and lists them in Add Component, Keep after Stop writes them. A type
 * whose script (or export) is gone is unregistered again: its components are Missing (kept as-is).
 *
 * Plain data + functions.
 */
import { componentTypeDefOfMeta, type PropMeta } from './script';
import {
  registerComponentType,
  unregisterComponentType,
  type ComponentTypeDef,
  type SceneRegistry,
} from './registry';

/** The registry owner of the project's script component types. */
export const PROJECT_COMPONENT_OWNER = 'project';

/** One project component type as the editor learns it (`scripts.state` components). */
export type ProjectComponentSchema = {
  id: string;
  /** Shown in the inspector / Add Component (default: the id). */
  label?: string;
  props: readonly PropMeta[];
};

/** The project's component types now in `r`, in registration order. */
export function projectComponentTypes(r: SceneRegistry): ComponentTypeDef[] {
  return [...r.components.values()].filter((c) => c.owner === PROJECT_COMPONENT_OWNER);
}

const sameSchema = (def: ComponentTypeDef, s: ProjectComponentSchema): boolean =>
  def.label === (s.label ?? s.id) && JSON.stringify(def.props ?? []) === JSON.stringify(s.props);

/**
 * Makes the project types of `r` exactly `list`: new ones registered, changed ones replaced, the
 * others removed. An id another owner holds (a core / extension actor or component type) is left
 * alone and reported in `skipped`. `changed` = the registry changed.
 */
export function syncProjectComponentTypes(
  r: SceneRegistry,
  list: readonly ProjectComponentSchema[],
): { changed: boolean; skipped: string[] } {
  let changed = false;
  const skipped: string[] = [];
  const wanted = new Set<string>();
  for (const s of list) {
    const cur = r.components.get(s.id);
    if (r.actors.has(s.id) || (cur && cur.owner !== PROJECT_COMPONENT_OWNER) || wanted.has(s.id)) {
      if (!skipped.includes(s.id)) skipped.push(s.id);
      continue;
    }
    wanted.add(s.id);
    if (cur && sameSchema(cur, s)) continue;
    if (cur) unregisterComponentType(r, s.id);
    registerComponentType(
      r,
      componentTypeDefOfMeta(s.id, s.props, {
        owner: PROJECT_COMPONENT_OWNER,
        ...(s.label !== undefined ? { label: s.label } : {}),
      }),
    );
    changed = true;
  }
  for (const def of projectComponentTypes(r))
    if (!wanted.has(def.id)) {
      unregisterComponentType(r, def.id);
      changed = true;
    }
  return { changed, skipped };
}
