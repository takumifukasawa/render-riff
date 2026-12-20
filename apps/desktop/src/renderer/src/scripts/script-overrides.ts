/**
 * EDITOR window (SA04, decision 0022 C): what the output's `script.overrides` says the scripts'
 * override patch holds, read for the inspector ("Driven by script"). Only which fields of which
 * entities are overridden; SA04b: their effective values come as `script.values` (the inspector)
 * and with each Scene view frame (scene-view/shown-doc.ts `playDocOf`). Pure.
 */
import {
  effectiveEntity,
  overrideFieldOfPath,
  overridePathOfField,
  type Entity,
  type OverridePatch,
  type Scene,
  type SceneOp,
  type ScenePath,
} from '@render-riff/scene';
import type { ScriptOverridesEvent } from '../host/protocol';

const EMPTY: readonly string[] = Object.freeze([]);

/** The overridden fields of one entity (`transform.t`, `components.<id>.data.color`, ...). */
export function scriptFieldsOf(e: ScriptOverridesEvent | null, id: string): readonly string[] {
  return e?.entities.find((x) => x.id === id)?.fields ?? EMPTY;
}

/** TL11: the fields the timeline layer holds on one entity (`script.overrides.timeline`). */
export function timelineFieldsOf(e: ScriptOverridesEvent | null, id: string): readonly string[] {
  return e?.timeline?.find((x) => x.id === id)?.fields ?? EMPTY;
}

/**
 * TL11: a control editing one of the timeline-held fields is read-only like a script-driven one:
 * the two sets merged (order kept, no duplicates). Composition is timeline over script (0028 §5).
 */
export function mergeDrivenFields(
  script: readonly string[],
  timeline: readonly string[],
): readonly string[] {
  if (timeline.length === 0) return script;
  if (script.length === 0) return timeline;
  return [...script, ...timeline.filter((f) => !script.includes(f))];
}

/**
 * SA04b: `entity` with the scripts' effective values (the `script.values` patch) of its
 * overridden fields; `entity` itself when the patch has none for it.
 */
export function effectiveEntityOf(entity: Entity, patch: OverridePatch | null | undefined): Entity {
  return patch ? effectiveEntity(entity, patch) : entity;
}

/**
 * SA04b: the scene field a path edits (`transform.t|r|s`; SA05c:
 * `components.<component id>.data.<key>`; SB07: nested data keys too,
 * `components.<id>.data.bloom.intensity`), or null (a path no script can override). A path into a tuple
 * (`['transform', 't', 1]`) names the tuple's field.
 */
export function scriptFieldOfPath(path: readonly (string | number)[]): string | null {
  const end = path.findIndex((k) => typeof k !== 'string');
  return overrideFieldOfPath(end < 0 ? path : path.slice(0, end));
}

/**
 * SA05c: the overridden prop keys of component `componentId` among an entity's fields
 * (`components.<id>.data.<key>`), in field order.
 */
export function componentFieldKeys(fields: readonly string[], componentId: string): string[] {
  const prefix = `components.${componentId}.data.`;
  return fields.filter((f) => f.startsWith(prefix)).map((f) => f.slice(prefix.length));
}

/**
 * SA04b: a script writes the field `path` edits (the row is read-only in Play). SB07: also when
 * `path` holds a driven field (a control editing a whole nested object).
 */
export function isScriptDrivenPath(
  fields: readonly string[] | undefined,
  path: readonly (string | number)[],
): boolean {
  if (!fields || fields.length === 0) return false;
  return fields.some((f) => {
    const p = overridePathOfField(f);
    return p !== null && overlaps(p, path);
  });
}

/** One path is the other or lies inside it. */
function overlaps(a: readonly (string | number)[], b: readonly (string | number)[]): boolean {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * RV02: `path` with a component addressed by index (`['components', 1, ...]`) rewritten to the
 * component's id on `scene` (the fields name components by id); unchanged otherwise.
 */
export function idAddressedPath(scene: Scene | undefined, id: string, path: ScenePath): ScenePath {
  if (!scene || path[0] !== 'components' || typeof path[1] !== 'number') return path;
  const c = scene.entities.find((e) => e.id === id)?.components?.[path[1]] as
    { id?: unknown } | undefined;
  return c && typeof c.id === 'string' ? ['components', c.id, ...path.slice(2)] : path;
}

/**
 * SA05 (decision 0023): the index of the first `set` op that would change a script-driven field
 * (the field itself, a part of it or an object holding it), or -1. `driven` = the output's
 * `script.overrides` entities. The API refuses such an op during Play. RV02: `scene` (the Play
 * scene) resolves a component addressed by index to its id.
 */
export function scriptDrivenOpIndex(
  ops: readonly SceneOp[],
  driven: readonly { id: string; fields: readonly string[] }[],
  scene?: Scene,
): number {
  if (driven.length === 0) return -1;
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i]!;
    if (op.op !== 'set') continue;
    const fields = driven.find((d) => d.id === op.id)?.fields;
    if (!fields) continue;
    const path = idAddressedPath(scene, op.id, op.path);
    for (const f of fields) {
      const p = overridePathOfField(f);
      if (p && overlaps(p, path)) return i;
    }
  }
  return -1;
}
