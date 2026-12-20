/**
 * TBR2 (decision 0031 D16): the EFFECTIVE values of the selected entities' timeline-held fields,
 * as the picture shows them, for the editor (gizmo layout, inspector, record start values).
 *
 * - The output computes them for the PRIMARY selected entity only (`HELD_SELECTION_CAP`, RR3):
 *   one entity, independent of the selection size and the track count. Nothing is computed (and nothing allocated) while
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

import type { EffectiveStamp, EffectiveValues } from './protocol';

export type { EffectiveStamp, EffectiveValues };

/** A `timelineDirector` component (entity id + component id). */
export type StampDirector = { readonly entity: string; readonly component: string };

/** The stamp key of a director (`<entity>\0<component>`: ids may contain any other character). */
export const directorStampKey = (d: StampDirector): string => `${d.entity}\u0000${d.component}`;

/**
 * RR3 (state L2): the stamp also names the timeline snapshot version its layers were built from and
 * the primary selected entity its held values are for, as reserved keys (two leading separators: no
 * director key starts so). `stampTickOf` ignores them unless given a `StampGuard`.
 */
export const STAMP_SEQ_KEY = '\u0000\u0000seq';
/** The reserved stamp key naming the primary selected entity `id`. */
export const selectionStampKey = (id: string): string => `\u0000\u0000sel\u0000${id}`;

/**
 * What the editor knows NOW, that a stamp must agree with to be fresh: `seq` the timeline snapshot
 * version it last sent (the stamp's must be at least that: a record commit / Undo / lane edit
 * since then is in the values), `selected` its primary selected entity id (the stamp must be for
 * it). A field left out / null is not checked.
 */
export type StampGuard = { readonly seq?: number | null; readonly selected?: string | null };

const has = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/**
 * The tick director `d` was evaluated at for the payload stamped `stamp`, or null (not in it, or
 * the stamp fails `guard`: it predates the editor's timeline version / is for another selection).
 */
export function stampTickOf(
  stamp: EffectiveStamp | null | undefined,
  d: StampDirector,
  guard?: StampGuard,
): number | null {
  if (!stamp) return null;
  if (guard) {
    if (guard.seq != null) {
      const seq = has(stamp, STAMP_SEQ_KEY) ? stamp[STAMP_SEQ_KEY]! : null;
      if (seq === null || seq < guard.seq) return null;
    }
    if (guard.selected != null && !has(stamp, selectionStampKey(guard.selected))) return null;
  }
  const k = directorStampKey(d);
  return has(stamp, k) ? stamp[k]! : null;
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
 * RR3 (perf M1): how many of the selected entities get effective values: the PRIMARY one (the
 * first), like recording (D12) and the gizmo / inspector, which show one entity. Bounds the
 * per-frame cost whatever the selection size.
 */
export const HELD_SELECTION_CAP = 1;

const indexes = new WeakMap<Scene, Map<string, Entity>>();
/** id -> entity of `scene`, built once per scene object (a scene is replaced, never mutated). */
export function entityIndexOf(scene: Scene): ReadonlyMap<string, Entity> {
  let m = indexes.get(scene);
  if (!m) {
    m = new Map();
    for (const e of scene.entities) if (!m.has(e.id)) m.set(e.id, e);
    indexes.set(scene, m);
  }
  return m;
}

/**
 * D16: the held fields of the first `HELD_SELECTION_CAP` of the `selected` entities of `scene`
 * (the authored mirror) as they render: the scripts' `patch` then the timeline `stack` on top.
 * Null when none of them has a held field or an activation now. Allocates only for a selected
 * entity the stack drives.
 */
export function selectedHeldPatch(
  scene: Scene | null,
  patch: OverridePatch,
  stack: TimelineStack,
  selected: readonly string[],
): OverridePatch | null {
  if (!scene || selected.length === 0) return null;
  let out: OverridePatch | null = null;
  const n = Math.min(selected.length, HELD_SELECTION_CAP);
  for (let i = 0; i < n; i++) {
    const id = selected[i]!;
    const activation = timelineStackActivation(stack, id);
    let any = activation !== undefined;
    for (const l of stack.layers) {
      if (any) break;
      const fields = l.byEntity.get(id);
      if (fields) for (const f of fields) if (f.held) any = true;
    }
    if (!any) continue;
    const e = entityIndexOf(scene).get(id);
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
