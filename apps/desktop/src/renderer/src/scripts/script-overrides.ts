/**
 * EDITOR window (SA04, decision 0022 C): what the output's `script.overrides` says the scripts'
 * override patch holds, read for the inspector ("Driven by script"). Only which fields of which
 * entities are overridden; SA04b: their effective values come as `script.values` (the inspector)
 * and with each Scene view frame (scene-view/shown-doc.ts `playDocOf`). Pure.
 */
import { effectiveEntity, type Entity, type OverridePatch } from '@render-riff/scene';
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
 * SA04b: the scene field a path edits (`transform.t|r|s`, `actor.data.<key>`), or null (a path
 * no script can override).
 */
export function scriptFieldOfPath(path: readonly (string | number)[]): string | null {
  if (path[0] === 'transform' && (path[1] === 't' || path[1] === 'r' || path[1] === 's'))
    return `transform.${path[1]}`;
  if (path[0] === 'actor' && path[1] === 'data' && typeof path[2] === 'string')
    return `actor.data.${path[2]}`;
  return null;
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
