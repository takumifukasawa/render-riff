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
import { componentTypeDefOfMeta, propMetaProblem, type PropMeta } from './script';
import {
  registerComponentType,
  unregisterComponentType,
  type ComponentTypeDef,
  type SceneRegistry,
} from './registry';
import type { ComponentItem, JsonObject, Scene } from './types';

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

/** One stored prop value that no longer fits its component type's schema (SB03b). */
export type PropFix = {
  entityId: string;
  entityName: string;
  componentId: string;
  /** The component type id; `label` is what the user sees (the export name). */
  type: string;
  label: string;
  key: string;
  from: unknown;
  to: unknown;
  /** Why it does not fit (`must be ...`). */
  problem: string;
};

const copyValue = (v: unknown): unknown => (Array.isArray(v) ? [...(v as unknown[])] : v);

/**
 * SB03b (decision 0022 C): the stored prop values of the project's components that do not fit the
 * registered schema (a number that became an enum, one outside a new range, an enum value that is
 * gone), each with the prop's default. Keys the schema does not know and keys that are absent are
 * left alone; a type that is not registered (Missing) is never touched.
 */
export function projectPropFixes(scene: Scene, r: SceneRegistry): PropFix[] {
  const out: PropFix[] = [];
  for (const e of scene.entities)
    for (const c of e.components) {
      const def = r.components.get(c.type);
      if (def?.owner !== PROJECT_COMPONENT_OWNER || !def.props) continue;
      for (const m of def.props) {
        if (!(m.key in c.data)) continue;
        const problem = propMetaProblem(m, c.data[m.key]);
        if (problem)
          out.push({
            entityId: e.id,
            entityName: e.name,
            componentId: c.id,
            type: c.type,
            label: def.label,
            key: m.key,
            from: c.data[m.key],
            to: copyValue(m.default),
            problem,
          });
      }
    }
  return out;
}

/**
 * The components list of entity `id` with `fixes` applied (their values replaced by the defaults).
 * One `set ['components']` per entity is how a repair is applied: the op applier checks the whole
 * entity after each op, so fixing component by component would fail on the next misfit.
 */
export function fixedComponents(
  scene: Scene,
  id: string,
  fixes: readonly PropFix[],
): ComponentItem[] | null {
  const e = scene.entities.find((x) => x.id === id);
  if (!e) return null;
  return e.components.map((c) => {
    const mine = fixes.filter((f) => f.entityId === id && f.componentId === c.id);
    if (mine.length === 0) return c;
    const data: JsonObject = { ...c.data };
    for (const f of mine) data[f.key] = f.to;
    return { ...c, data };
  });
}

/** `scene` with every misfit prop value reset (pure; the same scene when nothing misfits). */
export function repairProjectProps(
  scene: Scene,
  r: SceneRegistry,
): { scene: Scene; fixes: PropFix[] } {
  const fixes = projectPropFixes(scene, r);
  if (fixes.length === 0) return { scene, fixes };
  const ids = new Set(fixes.map((f) => f.entityId));
  return {
    scene: {
      ...scene,
      entities: scene.entities.map((e) =>
        ids.has(e.id) ? { ...e, components: fixedComponents(scene, e.id, fixes)! } : e,
      ),
    },
    fixes,
  };
}
