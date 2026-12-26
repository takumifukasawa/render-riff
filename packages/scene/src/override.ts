/**
 * SA04 (decision 0022 C): the output-local OVERRIDE PATCH. Script writes never touch the authored
 * scene (the editor owns it, the output never edits it): they go to a sparse patch with the
 * Entity shape, and what renders is `effective(authored, patch)`. The same function serves the
 * renderer, the API and X1 players. Stop / Restart drop the patch (the runner clears it).
 *
 * - Patch: entity id -> `{ transform?: {t?, r?, s?}, components?: {<component id>: {data:
 *   {<key>: value}}} }` (plain JSON). SA05c: component props (a component item's data keys) can
 *   be overridden (one component driving another). V604 (decision 0024 A): the role is the
 *   primary component, so its data is a component's too; an `actor` path / patch is refused.
 * - Fields: `transform.t` / `transform.r` / `transform.s` / `components.<component id>.data.<key>`
 *   (SA05c). V605: `transform.r` is Euler degrees (YXZ), written as a whole tuple (a quaternion
 *   is refused with the hint to convert it with `fromQuat`). SB07: a data field may be nested to any depth
 *   (`components.<id>.data.bloom.intensity`): the field name is
 *   the scene path joined with dots (data keys never contain a dot). The patch's data mirrors the
 *   nesting (`{bloom: {intensity: 2}}`) and holds LEAVES only (a plain object that is not a
 *   `{param}` binding is a group); `effective` merges groups key by key. Whether a path is a
 *   group is the authored value's shape: a write of an object at a group path writes each key it
 *   gives (recursively), so the writer owns every leaf it gave (a whole object = the whole
 *   group); keys it leaves out keep their value, and a write of one leaf leaves its siblings as
 *   they were (authored, or another owner's). Each field has one
 *   owner (a component instance key or a system key): the last writer of the field owns it; when
 *   an owner goes (instance destroyed / removed) its fields are dropped and the entity shows its
 *   authored value again; when an entity goes its fields are dropped, so are a component's when
 *   the component goes from its entity (`pruneOverrides`).
 * - A script write wins over an authored edit. During Play the editor shows a script-driven field
 *   read-only with its effective value (decision 0023: its gizmo handle disabled, no ghost); the
 *   output sends the patch (`readOverridePatch` reads it off the port) so the editor can apply
 *   `effective` too.
 * - Written values are checked against the authored value's shape (a bad value would break the
 *   renderers) and copied (a later mutation of the script's array does not leak in).
 *
 * Plain data + functions.
 */
import { sceneRegistry } from './core';
import {
  finiteTuple,
  isAnimatableNumber,
  isId,
  isJson,
  isPlainObject,
  RESERVED_IDS,
} from './checks';
import { componentDataProblem, KIND_KEY, type SceneRegistry } from './registry';
import { ACTOR_GONE } from './validate';
import { drivenMaterialData, writableData } from './mesh-material';
import { rotationProblem } from './rotation';
import { vfxOverrideWriteProblem } from './vfx-instances';
import type { ComponentItem, Entity, JsonObject, Scene, Transform, Vec3 } from './types';

/** One entity's overridden fields (a sparse Entity). */
export type EntityPatch = {
  transform?: Partial<Transform>;
  /** SA05c: component id -> its overridden data keys. */
  components?: { [componentId: string]: { data: JsonObject } };
};
/** Entity id -> its overridden fields. */
export type OverridePatch = { [id: string]: EntityPatch };

/**
 * Where a script writes. `['transform']` = t, r and s at once. SB07: data paths may go deeper
 * than one key (`['components', <id>, 'data', 'bloom', 'intensity']`).
 */
export type OverridePath =
  | readonly ['transform']
  | readonly ['transform', 't' | 'r' | 's']
  | readonly ['components', string, 'data', string, ...string[]];

/**
 * SA05c: checks / converts a value written to a component data key (replaces the check against
 * the authored value's shape; e.g. the runner checks a script component's prop schema). Returns
 * the value to store (a copy), throws to refuse.
 */
export type ComponentWriteCheck = (key: string, value: unknown, item: ComponentItem) => unknown;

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

/** What applying a patch asks the registry: the materials of the meshes (the range of a value). */
type Materials = Pick<SceneRegistry, 'materials'>;

/** The scene with the patch applied (the authored scene itself when nothing applies). */
export function effective(
  authored: Scene,
  patch: OverridePatch,
  registry: Materials = sceneRegistry,
): Scene {
  let out: Entity[] | null = null;
  for (let i = 0; i < authored.entities.length; i++) {
    const e = authored.entities[i]!;
    const p = Object.prototype.hasOwnProperty.call(patch, e.id) ? patch[e.id] : undefined;
    if (!p) continue;
    out ??= authored.entities.slice();
    out[i] = applyEntityPatch(e, p, registry);
  }
  return out ? { ...authored, entities: out } : authored;
}

/** SA04b: one entity with the patch applied (`e` itself when the patch has nothing for it). */
export function effectiveEntity(
  e: Entity,
  patch: OverridePatch,
  registry: Materials = sceneRegistry,
): Entity {
  const p = Object.prototype.hasOwnProperty.call(patch, e.id) ? patch[e.id] : undefined;
  return p ? applyEntityPatch(e, p, registry) : e;
}

const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** SB07: a nested data object (a plain object that is not a `{param}` binding). */
const isGroup = (v: unknown): v is JsonObject => isPlainObject(v) && !isAnimatableNumber(v);

/**
 * SB07: `authored` data with the patch's data merged over it: a group in the patch merges key by
 * key into the authored group (a new object), a leaf replaces. Keys naming Object.prototype
 * members are ignored (a patch read off the port is untrusted).
 */
export function mergeOverrideData(authored: JsonObject, patch: JsonObject): JsonObject {
  const out: JsonObject = { ...authored };
  for (const k of Object.keys(patch)) {
    if (RESERVED_IDS.has(k)) continue;
    const pv = patch[k];
    const av = hasOwn(authored, k) ? authored[k] : undefined;
    out[k] = isGroup(pv) ? mergeOverrideData(isGroup(av) ? av : {}, pv) : pv!;
  }
  return out;
}

function applyEntityPatch(e: Entity, p: EntityPatch, registry: Materials): Entity {
  const t = p.transform;
  const c = p.components;
  return {
    ...e,
    transform: t ? { ...e.transform, ...t } : e.transform,
    components: c
      ? e.components.map((item) =>
          hasOwn(c, item.id) ? withPatch(item, c[item.id]!.data, registry) : item,
        )
      : e.components,
  };
}

function withPatch(item: ComponentItem, patch: JsonObject, registry: Materials): ComponentItem {
  const next = { ...item, data: mergeOverrideData(item.data, patch) };
  drivenMaterialData(next, patch, registry); // F4R
  return next;
}

/** SA05c: the field name of a component data key (SB07: `key` may be a dotted nested path). */
export const componentField = (componentId: string, key: string): string =>
  `components.${componentId}.data.${key}`;

/** SB07: a data key a field can name (no dot: dots separate the levels of a field name). */
const isDataKey = (k: unknown): k is string =>
  typeof k === 'string' && k.length > 0 && !k.includes('.') && !RESERVED_IDS.has(k);

/**
 * SB07: the override field a scene path names (`transform.t|r|s`,
 * `components.<component id>.data.<key>...`: the path joined with dots), or null (a path no
 * script field is: a tuple element, a whole data object, a component addressed by index).
 */
export function overrideFieldOfPath(path: readonly (string | number)[]): string | null {
  if (path[0] === 'transform')
    return path.length === 2 && isTransformKey(path[1]) ? `transform.${path[1]}` : null;
  if (path[0] === 'components' && path[2] === 'data' && path.length >= 4 && isId(path[1]))
    return path.slice(3).every(isDataKey) ? path.join('.') : null;
  return null;
}

/** SB07: the scene path of an override field (the inverse of `overrideFieldOfPath`), or null. */
export function overridePathOfField(field: string): string[] | null {
  const p = field.split('.');
  return overrideFieldOfPath(p) === null ? null : p;
}

const TRANSFORM_KEYS = ['t', 'r', 's'] as const;
type TransformKey = (typeof TRANSFORM_KEYS)[number];

const fieldKey = (id: string, field: string) => `${id}\u0000${field}`;

/**
 * A script write: `owner` (instance / system key) sets the field at `path` on `entity` (the
 * authored entity: the value's shape is checked against it; SA05c: for a component data key
 * `check` replaces that when given). SB07: a data path may be nested; an object written at a
 * group path writes each key it gives. Throws (`overrideWriteError`) for a path that cannot be
 * overridden or a value of the wrong shape (nothing changes then).
 */
export function writeOverride(
  o: Overrides,
  owner: string,
  entity: Entity,
  path: OverridePath,
  value: unknown,
  check?: ComponentWriteCheck,
  registry: SceneRegistry = sceneRegistry,
): void {
  const id = entity.id;
  // RV01: ids / keys that name Object.prototype members never reach a plain map
  for (const k of path.slice(1)) {
    if (typeof k === 'string' && RESERVED_IDS.has(k))
      throw overrideWriteError(`path ${JSON.stringify(path)}: ${k} cannot be written`);
  }
  if (RESERVED_IDS.has(id)) throw overrideWriteError(`entity id ${id} cannot be overridden`);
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
  if ((path[0] as string) === 'actor')
    throw overrideWriteError(`path ${JSON.stringify(path)}: ${ACTOR_GONE}`);
  if (
    path[0] === 'components' &&
    path[2] === 'data' &&
    path.length >= 4 &&
    typeof path[1] === 'string'
  ) {
    const cid = path[1];
    const keys = dataKeys(path, 3);
    const item = entity.components.find((c) => c.id === cid);
    if (!item) throw overrideWriteError(`${id} has no component ${cid}`);
    const def = registry.components.get(item.type);
    // decision 0024 Open 3: scripts may switch a non-script component on / off (Play only: the
    // patch); a script component's own `enabled` stays the editor's (onEnable / onDisable, later)
    if (keys[0] === 'enabled' && (check || !def || def.props !== undefined))
      throw overrideWriteError(
        `${componentField(cid, 'enabled')}: scripts cannot enable / disable a script component (its data.enabled is the editor's)`,
      );
    // V6R01: a Missing component (no def, no check) has nothing to check a write against; its data
    // stays as authored (decision 0024 A "Missing types")
    if (!def && !check)
      throw overrideWriteError(
        `${[`components.${cid}.data`, ...keys].join('.')}: component ${item.type} is Missing (type not loaded): its data cannot be written`,
      );
    if (keys[0] === KIND_KEY && def && def.kinds.length > 0)
      throw overrideWriteError(
        `${componentField(cid, KIND_KEY)}: scripts cannot switch the kind (it replaces the whole component data)`,
      );
    const base = `components.${cid}.data`;
    const vfx = vfxOverrideWriteProblem(id, item, keys);
    if (vfx) throw overrideWriteError(`${[base, ...keys].join('.')}: ${vfx}`);
    // SA05c: a script component's props are checked against their schema (one level: no prop
    // kind is an object, so a deeper path is refused by the authored shape first)
    const leaves =
      check && keys.length === 1
        ? [{ keys, value: check(keys[0]!, value, item) }]
        : dataLeaves(base, writableData(item), keys, value);
    const current = o.patch[id]?.components?.[cid]?.data ?? {};
    if (!check && def) {
      const merged = mergeOverrideData(item.data, withLeaves(current, leaves));
      const problem = componentDataProblem(def, merged);
      if (problem)
        throw overrideWriteError(
          `${[base, ...keys].join('.')}: ${problem.slice(problem.indexOf('.') + 1)}`,
        );
    }
    const comps = ((o.patch[id] ??= {}).components ??= {});
    const data = (comps[cid] ??= { data: {} }).data;
    commitLeaves(o, owner, id, base, data, leaves);
    return;
  }
  throw overrideWriteError(
    `path ${JSON.stringify(path)}: only ['transform'], ['transform', 't' | 'r' | 's'] and ['components', <component id>, 'data', <key>, ...] can be written`,
  );
}

/** SB07: the data keys of a write path from index `from` (each a non-empty string, no dot). */
function dataKeys(path: readonly unknown[], from: number): string[] {
  const keys = path.slice(from);
  for (const k of keys) {
    if (typeof k !== 'string' || k.length === 0)
      throw overrideWriteError(`path ${JSON.stringify(path)}: data keys must be non-empty strings`);
    if (k.includes('.'))
      throw overrideWriteError(
        `path ${JSON.stringify(path)}: a data key cannot contain a dot (give the nested keys as separate path items)`,
      );
  }
  return keys as string[];
}

/** One leaf to store: its keys under the data object and its (checked, copied) value. */
type Leaf = { keys: string[]; value: unknown };

/**
 * SB07: the leaves a write of `value` at `keys` under `authored` (a data object; `base` names it
 * in errors) stores. Every key above the last must be a group in the authored data; at a group
 * the value must be an object whose keys are written one by one (recursively); at a leaf the
 * value is checked against the authored value's shape (M1c: `writableData`, so a mesh's material
 * values have a shape when the entity stores none).
 */
function dataLeaves(base: string, authored: JsonObject, keys: string[], value: unknown): Leaf[] {
  let cur: JsonObject = authored;
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i]!;
    const next = hasOwn(cur, k) ? cur[k] : undefined;
    if (!isGroup(next))
      throw overrideWriteError(
        `${[base, ...keys.slice(0, i + 1)].join('.')} is not an object (cannot write ${[base, ...keys].join('.')})`,
      );
    cur = next;
  }
  const out: Leaf[] = [];
  const walk = (at: string[], container: JsonObject, v: unknown): void => {
    const k = at[at.length - 1]!;
    const field = [base, ...at].join('.');
    const a = hasOwn(container, k) ? container[k] : undefined;
    if (isGroup(a)) {
      if (!isGroup(v))
        throw overrideWriteError(`${field}: must be an object (its keys are written)`);
      for (const sub of Object.keys(v)) {
        if (!isDataKey(sub))
          throw overrideWriteError(`${field}: key ${JSON.stringify(sub)} cannot be written`);
        walk([...at, sub], a, v[sub]);
      }
      return;
    }
    out.push({ keys: at, value: checkedDataValue(field, k, container, v) });
  };
  walk(keys, cur, value);
  return out;
}

/** SB07: a copy of the patch data `data` with `leaves` set (for the validate check). */
function withLeaves(data: JsonObject, leaves: readonly Leaf[]): JsonObject {
  const out = JSON.parse(JSON.stringify(data)) as JsonObject;
  for (const l of leaves) setLeaf(out, l.keys, l.value);
  return out;
}

function setLeaf(data: JsonObject, keys: readonly string[], value: unknown): void {
  let cur = data;
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i]!;
    const next = hasOwn(cur, k) ? cur[k] : undefined;
    if (!isGroup(next)) cur[k] = {};
    cur = cur[k] as JsonObject;
  }
  cur[keys[keys.length - 1]!] = value as JsonObject[string];
}

/** SB07: stores `leaves` in the patch data `data` (under field prefix `base`), owned by `owner`. */
function commitLeaves(
  o: Overrides,
  owner: string,
  id: string,
  base: string,
  data: JsonObject,
  leaves: readonly Leaf[],
): void {
  for (const l of leaves) {
    const before = readLeaf(data, l.keys);
    const changed = !before.found || !sameJson(before.value, l.value);
    setLeaf(data, l.keys, l.value);
    own(o, owner, id, [base, ...l.keys].join('.'), changed);
  }
}

function readLeaf(data: JsonObject, keys: readonly string[]): { found: boolean; value?: unknown } {
  let cur: unknown = data;
  for (const k of keys) {
    if (!isPlainObject(cur) || !hasOwn(cur, k)) return { found: false };
    cur = cur[k];
  }
  return { found: true, value: cur };
}

const isTransformKey = (k: unknown): k is TransformKey => k === 't' || k === 'r' || k === 's';

/** Why `v` cannot be `transform.<k>` (r: Euler degrees, `rotationProblem`), or null. */
function transformProblem(k: TransformKey, v: unknown): string | null {
  if (k === 'r') return rotationProblem(v);
  return finiteTuple(v, 3) ? null : 'must be 3 finite numbers';
}

function checkTransform(k: TransformKey, v: unknown): void {
  const p = transformProblem(k, v);
  if (p) throw overrideWriteError(`transform.${k}: ${p}`);
}

function setTransform(o: Overrides, owner: string, id: string, k: TransformKey, v: number[]): void {
  const t = ((o.patch[id] ??= {}).transform ??= {});
  const prev = t[k];
  const changed = !prev || !sameNums(prev, v);
  if (changed) (t as Record<TransformKey, Vec3>)[k] = v.slice() as Vec3;
  own(o, owner, id, `transform.${k}`, changed);
}

function own(o: Overrides, owner: string, id: string, field: string, changed: boolean): void {
  o.owners.set(fieldKey(id, field), owner);
  if (changed) o.revision++;
}

/**
 * The value to store for data `key` (actor data / component data; a copy), or throws when its
 * shape is wrong. `field` names it in the error.
 */
function checkedDataValue(field: string, key: string, authored: JsonObject, v: unknown): unknown {
  const bad = (what: string) => overrideWriteError(`${field}: must be ${what}`);
  if (hasOwn(authored, key)) {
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

/** SB07: deletes the leaf at `keys` in `data` and the groups it leaves empty. True when found. */
function deleteLeaf(data: JsonObject, keys: readonly string[]): boolean {
  const k = keys[0]!;
  if (!hasOwn(data, k)) return false;
  if (keys.length === 1) {
    delete data[k];
    return true;
  }
  const next = data[k];
  if (!isGroup(next) || !deleteLeaf(next, keys.slice(1))) return false;
  if (Object.keys(next).length === 0) delete data[k];
  return true;
}

/** Removes one field (id, field) from the patch. True when something was there. */
function removeField(o: Overrides, id: string, field: string): boolean {
  o.owners.delete(fieldKey(id, field));
  const p = o.patch[id];
  const path = overridePathOfField(field);
  if (!p || !path) return false;
  let removed = false;
  if (path[0] === 'transform') {
    const k = path[1] as TransformKey;
    if (p.transform && k in p.transform) {
      delete p.transform[k];
      removed = true;
      if (Object.keys(p.transform).length === 0) delete p.transform;
    }
  } else if (p.components) {
    const cid = path[1]!;
    const data = hasOwn(p.components, cid) ? p.components[cid]!.data : undefined;
    if (data && deleteLeaf(data, path.slice(3))) {
      removed = true;
      if (Object.keys(data).length === 0) delete p.components[cid];
      if (Object.keys(p.components).length === 0) delete p.components;
    }
  }
  if (!p.transform && !p.components) delete o.patch[id];
  return removed;
}

/** SB07: the leaf fields of a patch data object (`base` = its field prefix), keys sorted per level. */
function leafFields(base: string, data: JsonObject, out: string[] = []): string[] {
  for (const k of Object.keys(data).sort()) {
    if (RESERVED_IDS.has(k)) continue;
    const v = data[k];
    if (isGroup(v)) leafFields(`${base}${k}.`, v, out);
    else out.push(`${base}${k}`);
  }
  return out;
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

/**
 * The entities `keep` refuses (gone from the scene) lose their fields; SA05c: so do the
 * components `keepComponent` refuses (gone from their entity).
 */
export function pruneOverrides(
  o: Overrides,
  keep: (id: string) => boolean,
  keepComponent?: (id: string, componentId: string) => boolean,
): void {
  let changed = false;
  for (const id of Object.keys(o.patch)) {
    if (keep(id)) continue;
    delete o.patch[id];
    changed = true;
  }
  if (keepComponent) {
    for (const [id, p] of Object.entries(o.patch)) {
      if (!p.components) continue;
      for (const cid of Object.keys(p.components)) {
        if (keepComponent(id, cid)) continue;
        for (const field of leafFields(`components.${cid}.data.`, p.components[cid]!.data))
          o.owners.delete(fieldKey(id, field));
        delete p.components[cid];
        changed = true;
      }
      if (Object.keys(p.components).length === 0) delete p.components;
      if (!p.transform && !p.components) delete o.patch[id];
    }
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
        ...Object.keys(p.components ?? {})
          .sort()
          .flatMap((cid) => leafFields(`components.${cid}.data.`, p.components![cid]!.data)),
      ];
      return { id, fields };
    });
}

/** SA04b: at most this many entities in a patch read off the port. */
export const MAX_PATCH_ENTITIES = 10_000;

/**
 * SA04b: a patch off the port (untrusted, e.g. sent with a Scene view frame): a well-formed copy
 * (ids, `transform.t|r|s` finite tuples, SA05c `components.<id>.data` plain JSON values), or
 * null. V604: an `actor` entry (the v5 form) makes it null.
 */
export function readOverridePatch(v: unknown): OverridePatch | null {
  if (!isPlainObject(v)) return null;
  const ids = Object.keys(v);
  if (ids.length > MAX_PATCH_ENTITIES) return null;
  const out: OverridePatch = {};
  for (const id of ids) {
    const p = v[id];
    if (!isId(id) || !isPlainObject(p)) return null;
    if (Object.keys(p).some((k) => k !== 'transform' && k !== 'components')) return null;
    const e: EntityPatch = {};
    if (p['transform'] !== undefined) {
      const t = p['transform'];
      if (!isPlainObject(t)) return null;
      const tr: Partial<Transform> = {};
      for (const k of Object.keys(t)) {
        if (!isTransformKey(k) || transformProblem(k, t[k])) return null;
        (tr as Record<TransformKey, Vec3>)[k] = (t[k] as number[]).slice() as Vec3;
      }
      e.transform = tr;
    }
    if (p['components'] !== undefined) {
      const c = p['components'];
      if (!isPlainObject(c)) return null;
      const comps: NonNullable<EntityPatch['components']> = {};
      for (const cid of Object.keys(c)) {
        const item = c[cid];
        if (!isId(cid) || !isPlainObject(item)) return null;
        if (Object.keys(item).some((k) => k !== 'data')) return null;
        const d = item['data'];
        if (!isPlainObject(d) || !isJson(d)) return null;
        comps[cid] = { data: JSON.parse(JSON.stringify(d)) as JsonObject };
      }
      e.components = comps;
    }
    out[id] = e;
  }
  return out;
}
