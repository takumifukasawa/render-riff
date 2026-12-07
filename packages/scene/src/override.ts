/**
 * SA04 (decision 0022 C): the output-local OVERRIDE PATCH. Script writes never touch the authored
 * scene (the editor owns it, the output never edits it): they go to a sparse patch with the
 * Entity shape, and what renders is `effective(authored, patch)`. The same function serves the
 * renderer, the API and X1 players. Stop / Restart drop the patch (the runner clears it).
 *
 * - Patch: entity id -> `{ transform?: {t?, r?, s?}, actor?: {data?: {<key>: value}} }` (plain
 *   JSON). Only transforms and actor data can be overridden (components are not, in F1).
 * - Fields: `transform.t` / `transform.r` / `transform.s` / `actor.data.<key>`. Each field has one
 *   owner (a component instance key or a system key): the last writer of the field owns it; when
 *   an owner goes (instance destroyed / removed) its fields are dropped and the entity shows its
 *   authored value again; when an entity goes its fields are dropped (`pruneOverrides`).
 * - A script write wins over an authored edit. During Play the editor shows a script-driven field
 *   read-only with its effective value (decision 0023: its gizmo handle disabled, no ghost); the
 *   output sends the patch (`readOverridePatch` reads it off the port) so the editor can apply
 *   `effective` too.
 * - Written values are checked against the authored value's shape (a bad value would break the
 *   renderers) and copied (a later mutation of the script's array does not leak in).
 *
 * Plain data + functions.
 */
import { finiteTuple, isAnimatableNumber, isId, isJson, isPlainObject } from './checks';
import type { Entity, JsonObject, Quat, Scene, Transform, Vec3 } from './types';

/** One entity's overridden fields (a sparse Entity). */
export type EntityPatch = {
  transform?: Partial<Transform>;
  actor?: { data?: JsonObject };
};
/** Entity id -> its overridden fields. */
export type OverridePatch = { [id: string]: EntityPatch };

/** Where a script writes. `['transform']` = t, r and s at once. */
export type OverridePath =
  | readonly ['transform']
  | readonly ['transform', 't' | 'r' | 's']
  | readonly ['actor', 'data', string];

export type Overrides = {
  patch: OverridePatch;
  /** `<entity>\0<field>` -> owner. */
  owners: Map<string, string>;
  /** Bumped on every change of the patch (renderers compare it). */
  revision: number;
};

/** A refused script write (the runner reports it like any exception of the hook). */
export function overrideWriteError(message: string): Error {
  const e = new Error(message);
  e.name = 'OverrideWriteError';
  return e;
}

export function createOverrides(): Overrides {
  return { patch: {}, owners: new Map(), revision: 0 };
}

/** The scene with the patch applied (the authored scene itself when nothing applies). */
export function effective(authored: Scene, patch: OverridePatch): Scene {
  let out: Entity[] | null = null;
  for (let i = 0; i < authored.entities.length; i++) {
    const e = authored.entities[i]!;
    const p = Object.prototype.hasOwnProperty.call(patch, e.id) ? patch[e.id] : undefined;
    if (!p) continue;
    out ??= authored.entities.slice();
    out[i] = applyEntityPatch(e, p);
  }
  return out ? { ...authored, entities: out } : authored;
}

/** SA04b: one entity with the patch applied (`e` itself when the patch has nothing for it). */
export function effectiveEntity(e: Entity, patch: OverridePatch): Entity {
  const p = Object.prototype.hasOwnProperty.call(patch, e.id) ? patch[e.id] : undefined;
  return p ? applyEntityPatch(e, p) : e;
}

function applyEntityPatch(e: Entity, p: EntityPatch): Entity {
  const t = p.transform;
  const d = p.actor?.data;
  return {
    ...e,
    transform: t ? { ...e.transform, ...t } : e.transform,
    actor: d ? { ...e.actor, data: { ...e.actor.data, ...d } } : e.actor,
  };
}

const TRANSFORM_KEYS = ['t', 'r', 's'] as const;
type TransformKey = (typeof TRANSFORM_KEYS)[number];

const fieldKey = (id: string, field: string) => `${id}\u0000${field}`;

/**
 * A script write: `owner` (instance / system key) sets the field at `path` on `entity` (the
 * authored entity: the value's shape is checked against it). Throws (`overrideWriteError`) for a
 * path that cannot be overridden or a value of the wrong shape (nothing changes then).
 */
export function writeOverride(
  o: Overrides,
  owner: string,
  entity: Entity,
  path: OverridePath,
  value: unknown,
): void {
  const id = entity.id;
  if (path[0] === 'transform' && path.length === 1) {
    if (!isPlainObject(value)) throw overrideWriteError('transform: must be an object {t, r, s}');
    const parts = TRANSFORM_KEYS.filter((k) => k in value);
    for (const k of parts) checkTransform(k, value[k]);
    for (const k of parts) setTransform(o, owner, id, k, value[k] as number[]);
    return;
  }
  if (path[0] === 'transform' && path.length === 2 && isTransformKey(path[1])) {
    checkTransform(path[1], value);
    setTransform(o, owner, id, path[1], value as number[]);
    return;
  }
  if (
    path[0] === 'actor' &&
    path[1] === 'data' &&
    path.length === 3 &&
    typeof path[2] === 'string'
  ) {
    const key = path[2];
    const v = checkedActorValue(key, entity.actor.data, value);
    const p = (o.patch[id] ??= {});
    const data = ((p.actor ??= {}).data ??= {});
    const changed = !(key in data) || !sameJson(data[key], v);
    data[key] = v;
    own(o, owner, id, `actor.data.${key}`, changed);
    return;
  }
  throw overrideWriteError(
    `path ${JSON.stringify(path)}: only ['transform'], ['transform', 't' | 'r' | 's'] and ['actor', 'data', <key>] can be written`,
  );
}

const isTransformKey = (k: unknown): k is TransformKey => k === 't' || k === 'r' || k === 's';

function checkTransform(k: TransformKey, v: unknown): void {
  const n = k === 'r' ? 4 : 3;
  if (!finiteTuple(v, n)) throw overrideWriteError(`transform.${k}: must be ${n} finite numbers`);
}

function setTransform(o: Overrides, owner: string, id: string, k: TransformKey, v: number[]): void {
  const t = ((o.patch[id] ??= {}).transform ??= {});
  const prev = t[k];
  const changed = !prev || !sameNums(prev, v);
  if (changed) (t as Record<TransformKey, Vec3 | Quat>)[k] = v.slice() as Vec3 | Quat;
  own(o, owner, id, `transform.${k}`, changed);
}

function own(o: Overrides, owner: string, id: string, field: string, changed: boolean): void {
  o.owners.set(fieldKey(id, field), owner);
  if (changed) o.revision++;
}

/** The value to store for actor data `key` (a copy), or throws when its shape is wrong. */
function checkedActorValue(key: string, authored: JsonObject, v: unknown): unknown {
  const bad = (what: string) => overrideWriteError(`actor.data.${key}: must be ${what}`);
  if (key in authored) {
    const a = authored[key];
    if (typeof a === 'number' || isAnimatableNumber(a)) {
      if (!isAnimatableNumber(v)) throw bad('a finite number');
      return typeof v === 'number' ? v : { ...(v as JsonObject) };
    }
    if (typeof a === 'boolean' || typeof a === 'string') {
      if (typeof v !== typeof a) throw bad(`a ${typeof a}`);
      return v;
    }
    if (Array.isArray(a) && a.every((x) => typeof x === 'number')) {
      if (!finiteTuple(v, a.length)) throw bad(`${a.length} finite numbers`);
      return (v as number[]).slice();
    }
    if (a === null && (v === null || typeof v === 'string')) return v;
    throw bad('a value of the authored shape (this field cannot be overridden)');
  }
  if (typeof v === 'boolean' || typeof v === 'string') return v;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (Array.isArray(v) && v.every((x) => typeof x === 'number' && Number.isFinite(x)))
    return v.slice();
  throw bad('a finite number, a boolean, a string or an array of finite numbers');
}

const sameNums = (a: readonly number[], b: readonly number[]): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return sameNums(a as number[], b as number[]);
  if (isPlainObject(a) && isPlainObject(b))
    return a['param'] !== undefined && a['param'] === b['param'];
  return false;
}

/** Removes one field (id, field) from the patch. True when something was there. */
function removeField(o: Overrides, id: string, field: string): boolean {
  o.owners.delete(fieldKey(id, field));
  const p = o.patch[id];
  if (!p) return false;
  let removed = false;
  if (field.startsWith('transform.')) {
    const k = field.slice('transform.'.length) as TransformKey;
    if (p.transform && k in p.transform) {
      delete p.transform[k];
      removed = true;
      if (Object.keys(p.transform).length === 0) delete p.transform;
    }
  } else if (field.startsWith('actor.data.')) {
    const k = field.slice('actor.data.'.length);
    const data = p.actor?.data;
    if (data && k in data) {
      delete data[k];
      removed = true;
      if (Object.keys(data).length === 0) delete p.actor;
    }
  }
  if (!p.transform && !p.actor) delete o.patch[id];
  return removed;
}

/** Every field `owner` owns goes (the instance was destroyed / removed). */
export function dropOwnerOverrides(o: Overrides, owner: string): void {
  let changed = false;
  for (const [k, who] of [...o.owners]) {
    if (who !== owner) continue;
    const sep = k.indexOf('\u0000');
    if (removeField(o, k.slice(0, sep), k.slice(sep + 1))) changed = true;
  }
  if (changed) o.revision++;
}

/** The entities `keep` refuses (gone from the scene) lose their fields. */
export function pruneOverrides(o: Overrides, keep: (id: string) => boolean): void {
  let changed = false;
  for (const id of Object.keys(o.patch)) {
    if (keep(id)) continue;
    delete o.patch[id];
    changed = true;
  }
  for (const k of [...o.owners.keys()])
    if (!keep(k.slice(0, k.indexOf('\u0000')))) o.owners.delete(k);
  if (changed) o.revision++;
}

/** Stop / Restart: the whole patch goes. */
export function clearOverrides(o: Overrides): void {
  const had = Object.keys(o.patch).length > 0;
  o.patch = {};
  o.owners.clear();
  if (had) o.revision++;
}

/** The overridden fields per entity (entities by id, fields in a fixed order). */
export function overrideFields(o: Overrides): { id: string; fields: string[] }[] {
  return patchFields(o.patch);
}

/** SA04b: the fields of a bare patch (as `overrideFields`; e.g. one read off the port). */
export function patchFields(patch: OverridePatch): { id: string; fields: string[] }[] {
  return Object.keys(patch)
    .sort()
    .map((id) => {
      const p = patch[id]!;
      const fields = [
        ...TRANSFORM_KEYS.filter((k) => p.transform && k in p.transform).map(
          (k) => `transform.${k}`,
        ),
        ...Object.keys(p.actor?.data ?? {})
          .sort()
          .map((k) => `actor.data.${k}`),
      ];
      return { id, fields };
    });
}

/** SA04b: at most this many entities in a patch read off the port. */
export const MAX_PATCH_ENTITIES = 10_000;

/**
 * SA04b: a patch off the port (untrusted, e.g. sent with a Scene view frame): a well-formed copy
 * (ids, `transform.t|r|s` finite tuples, `actor.data` plain JSON values), or null.
 */
export function readOverridePatch(v: unknown): OverridePatch | null {
  if (!isPlainObject(v)) return null;
  const ids = Object.keys(v);
  if (ids.length > MAX_PATCH_ENTITIES) return null;
  const out: OverridePatch = {};
  for (const id of ids) {
    const p = v[id];
    if (!isId(id) || !isPlainObject(p)) return null;
    if (Object.keys(p).some((k) => k !== 'transform' && k !== 'actor')) return null;
    const e: EntityPatch = {};
    if (p['transform'] !== undefined) {
      const t = p['transform'];
      if (!isPlainObject(t)) return null;
      const tr: Partial<Transform> = {};
      for (const k of Object.keys(t)) {
        if (!isTransformKey(k) || !finiteTuple(t[k], k === 'r' ? 4 : 3)) return null;
        (tr as Record<TransformKey, Vec3 | Quat>)[k] = (t[k] as number[]).slice() as Vec3 | Quat;
      }
      e.transform = tr;
    }
    if (p['actor'] !== undefined) {
      const a = p['actor'];
      if (!isPlainObject(a) || Object.keys(a).some((k) => k !== 'data')) return null;
      const d = a['data'];
      if (d !== undefined) {
        if (!isPlainObject(d) || !isJson(d)) return null;
        e.actor = { data: JSON.parse(JSON.stringify(d)) as JsonObject };
      } else e.actor = {};
    }
    out[id] = e;
  }
  return out;
}
