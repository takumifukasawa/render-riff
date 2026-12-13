/**
 * TBR2 (decision 0031 D16): the EFFECTIVE values of the selected entities' timeline-held fields,
 * as the picture shows them, for the editor (gizmo layout, inspector, record start values).
 *
 * - The output computes them for the selection only (`sceneView.state.selected`): one or a few
 *   entities, independent of the track count. Nothing is computed (and nothing allocated) while
 *   nothing is selected or the timeline does not evaluate (Edit without Preview).
 * - `held` has the override patch shape (`OverridePatch`): the selected entities' held fields with
 *   the value of the composed entity (authored -> script patch -> timeline stack, 0028 §5), so
 *   `effective(effective(scene, scriptPatch), held)` is the entity as rendered. Kept apart from the
 *   scripts' patch so "Driven by script" keeps naming only script writes.
 * - `stamp` maps each evaluated director (`directorStampKey`) to the tick its timeline was
 *   evaluated at for these values (the `{director: tick}` stamp of 0031's shared contract): TBR3
 *   starts a record gesture only on a frame whose stamp for the pinned director is the record tick.
 * - Plain, structured-clone-able data (no class, no engine types); a snapshot is never mutated
 *   after it is handed out (the frame that carries it is posted later).
 *
 * Plain data + functions.
 */
import {
  effectiveEntity,
  isPlainObject,
  readOverridePatch,
  timelineStackActivation,
  timelineStackEntity,
  type EntityPatch,
  type Entity,
  type JsonObject,
  type OverridePatch,
  type Scene,
  type TimelineLayerField,
  type TimelineStack,
  type Vec3,
} from '@render-riff/scene';

/** Director (`directorStampKey`) -> the tick it was evaluated at. */
export type EffectiveStamp = { readonly [director: string]: number };

/** D16: the selected entities' held fields as shown, stamped with the ticks they belong to. */
export type EffectiveValues = {
  /** Selected entity id -> its timeline-held fields' effective values (may be empty). */
  readonly held: OverridePatch;
  readonly stamp: EffectiveStamp;
};

/** A `timelineDirector` component (entity id + component id). */
export type StampDirector = { readonly entity: string; readonly component: string };

/** The stamp key of a director (`<entity>\0<component>`: ids may contain any other character). */
export const directorStampKey = (d: StampDirector): string => `${d.entity}\u0000${d.component}`;

/** The tick director `d` was evaluated at for the payload stamped `stamp`, or null (not in it). */
export function stampTickOf(
  stamp: EffectiveStamp | null | undefined,
  d: StampDirector,
): number | null {
  if (!stamp) return null;
  const k = directorStampKey(d);
  return Object.prototype.hasOwnProperty.call(stamp, k) ? stamp[k]! : null;
}

/** Same keys and ticks. */
export function sameStamp(a: EffectiveStamp | null, b: EffectiveStamp | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) if (a[k] !== b[k]) return false;
  return true;
}

/** A plain JSON value, copied (arrays and objects deep). */
const copyJson = (v: unknown): unknown =>
  v === null || typeof v !== 'object' ? v : (JSON.parse(JSON.stringify(v)) as unknown);

/** Writes field `f`'s value of `now` into `p` (nothing when `now` has no value there). */
function addHeldField(p: EntityPatch, now: Entity, f: TimelineLayerField): void {
  if (f.transform) {
    (p.transform ??= {})[f.transform] = now.transform[f.transform].slice() as Vec3;
    return;
  }
  const cid = f.component;
  if (cid === null || f.keys.length === 0) return;
  const item = now.components.find((c) => c.id === cid);
  if (!item) return;
  let v: unknown = item.data;
  for (const k of f.keys) v = isPlainObject(v) ? v[k] : undefined;
  if (v === undefined) return;
  const comps = (p.components ??= {});
  let data: JsonObject = (comps[cid] ??= { data: {} }).data;
  for (let i = 0; i < f.keys.length - 1; i++) {
    const k = f.keys[i]!;
    const next = data[k];
    data = isPlainObject(next) ? next : (data[k] = {});
  }
  data[f.keys[f.keys.length - 1]!] = copyJson(v);
}

/**
 * D16: the held fields of the `selected` entities of `scene` (the authored mirror) as they render:
 * the scripts' `patch` then the timeline `stack` on top. Null when none of them has a held field
 * or an activation now. Allocates only for a selected entity the stack drives.
 */
export function selectedHeldPatch(
  scene: Scene | null,
  patch: OverridePatch,
  stack: TimelineStack,
  selected: readonly string[],
): OverridePatch | null {
  if (!scene || selected.length === 0) return null;
  let out: OverridePatch | null = null;
  for (const id of selected) {
    const activation = timelineStackActivation(stack, id);
    let any = activation !== undefined;
    for (const l of stack.layers) {
      if (any) break;
      const fields = l.byEntity.get(id);
      if (fields) for (const f of fields) if (f.held) any = true;
    }
    if (!any) continue;
    const e = scene.entities.find((x) => x.id === id);
    if (!e) continue;
    const now = timelineStackEntity(effectiveEntity(e, patch), stack);
    const p: EntityPatch = {};
    for (const l of stack.layers)
      for (const f of l.byEntity.get(id) ?? []) if (f.held) addHeldField(p, now, f);
    if (activation !== undefined)
      for (const c of now.components) {
        const comps = (p.components ??= {});
        (comps[c.id] ??= { data: {} }).data['enabled'] = c.data['enabled'] ?? activation;
      }
    out ??= {};
    out[id] = p;
  }
  return out;
}

/** `e` with the held values `held` applied (`e` itself when `held` has nothing for it). */
export const heldEntityOf = (e: Entity, held: OverridePatch | null | undefined): Entity =>
  held ? effectiveEntity(e, held) : e;

/** Off the port (untrusted): well-formed effective values (a copy) or null. */
export function readEffectiveValues(v: unknown): EffectiveValues | null {
  if (!isPlainObject(v)) return null;
  const held = readOverridePatch(v['held']);
  const s = v['stamp'];
  if (!held || !isPlainObject(s)) return null;
  const stamp: { [k: string]: number } = {};
  for (const k of Object.keys(s)) {
    const t = s[k];
    // a director key always has the separator (so it never names an Object.prototype member)
    if (!k.includes('\u0000') || typeof t !== 'number' || !Number.isFinite(t)) return null;
    stamp[k] = t;
  }
  return { held, stamp };
}
