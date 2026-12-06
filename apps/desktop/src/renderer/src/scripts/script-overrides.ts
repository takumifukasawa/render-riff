/**
 * EDITOR window (SA04, decision 0022 C): what the output's `script.overrides` says the scripts'
 * override patch holds, read for the inspector ("Driven by script") and the Scene view (ghosts).
 * Values never cross the port: only which fields of which entities are overridden. Pure.
 */
import type { ScriptOverridesEvent } from '../host/protocol';

const EMPTY: readonly string[] = Object.freeze([]);
const drivenCache = new WeakMap<ScriptOverridesEvent, readonly string[]>();

/** The entities whose transform is overridden (the same array for the same event). */
export function transformDrivenIds(e: ScriptOverridesEvent | null): readonly string[] {
  if (!e) return EMPTY;
  let ids = drivenCache.get(e);
  if (!ids) {
    ids = e.entities
      .filter((x) => x.fields.some((f) => f.startsWith('transform.')))
      .map((x) => x.id);
    drivenCache.set(e, ids);
  }
  return ids;
}

/** The overridden fields of one entity (`transform.t`, `actor.data.color`, ...). */
export function scriptFieldsOf(e: ScriptOverridesEvent | null, id: string): readonly string[] {
  return e?.entities.find((x) => x.id === id)?.fields ?? EMPTY;
}
