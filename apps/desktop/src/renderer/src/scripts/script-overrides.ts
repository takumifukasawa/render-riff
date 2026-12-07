/**
 * EDITOR window (SA04, decision 0022 C): what the output's `script.overrides` says the scripts'
 * override patch holds, read for the inspector ("Driven by script"). Only which fields of which
 * entities are overridden; SA04b: their effective values come as `script.values` (the inspector)
 * and with each Scene view frame (scene-view/shown-doc.ts `playDocOf`). Pure.
 */
import {
  componentField,
  effectiveEntity,
  type Entity,
  type OverridePatch,
  type Scene,
  type SceneOp,
  type ScenePath,
} from '@render-riff/scene';
import type { ScriptOverridesEvent } from '../host/protocol';

const EMPTY: readonly string[] = Object.freeze([]);

/** The overridden fields of one entity (`transform.t`, `actor.data.color`, ...). */
export function scriptFieldsOf(e: ScriptOverridesEvent | null, id: string): readonly string[] {
  return e?.entities.find((x) => x.id === id)?.fields ?? EMPTY;
}

/**
 * SA04b: `entity` with the scripts' effective values (the `script.values` patch) of its
 * overridden fields; `entity` itself when the patch has none for it.
 */
export function effectiveEntityOf(entity: Entity, patch: OverridePatch | null | undefined): Entity {
  return patch ? effectiveEntity(entity, patch) : entity;
}

/**
 * SA04b: the scene field a path edits (`transform.t|r|s`, `actor.data.<key>`; SA05c:
 * `components.<component id>.data.<key>`), or null (a path no script can override).
 */
export function scriptFieldOfPath(path: readonly (string | number)[]): string | null {
  if (path[0] === 'transform' && (path[1] === 't' || path[1] === 'r' || path[1] === 's'))
    return `transform.${path[1]}`;
  if (path[0] === 'actor' && path[1] === 'data' && typeof path[2] === 'string')
    return `actor.data.${path[2]}`;
  if (
    path[0] === 'components' &&
    typeof path[1] === 'string' &&
    path[2] === 'data' &&
    typeof path[3] === 'string'
  )
    return componentField(path[1], path[3]);
  return null;
}

/**
 * SA05c: the overridden prop keys of component `componentId` among an entity's fields
 * (`components.<id>.data.<key>`), in field order.
 */
export function componentFieldKeys(fields: readonly string[], componentId: string): string[] {
  const prefix = `components.${componentId}.data.`;
  return fields.filter((f) => f.startsWith(prefix)).map((f) => f.slice(prefix.length));
}

/** SA04b: a script writes the field `path` edits (the row is read-only in Play). */
export function isScriptDrivenPath(
  fields: readonly string[] | undefined,
  path: readonly (string | number)[],
): boolean {
  if (!fields || fields.length === 0) return false;
  const f = scriptFieldOfPath(path);
  return f !== null && fields.includes(f);
}

/**
 * SA05: a field name (`transform.t`, `actor.data.<key>`; SA05c: `components.<id>.data.<key>`,
 * split at the first `.data.`) as a scene path.
 */
function pathOfScriptField(field: string): readonly string[] | null {
  if (field.startsWith('transform.')) return ['transform', field.slice('transform.'.length)];
  if (field.startsWith('actor.data.')) return ['actor', 'data', field.slice('actor.data.'.length)];
  if (field.startsWith('components.')) {
    const rest = field.slice('components.'.length);
    const at = rest.indexOf('.data.');
    if (at <= 0) return null;
    return ['components', rest.slice(0, at), 'data', rest.slice(at + '.data.'.length)];
  }
  return null;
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
      const p = pathOfScriptField(f);
      if (p && overlaps(p, path)) return i;
    }
  }
  return -1;
}
