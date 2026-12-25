/**
 * The four scene edit ops (decision 0014 Q18 / Q32): set a value at a path, add entities, remove
 * an entity with its subtree, reparent. Every change to a scene (editor UI, undo / redo, MIDI,
 * sync to the output window) is a list of these ops.
 *
 * Pure and immutable: `applySceneOp(scene, op)` returns a NEW scene (untouched entities and arrays
 * keep their identity) plus the ops that undo it, computed at apply time. An op that is not valid
 * against the scene, or whose result would not pass `entitiesProblem` (validate.ts), throws a
 * `SceneOpError` and changes nothing. Ops are plain data (structured-clone-able, JSON except that
 * a `set` without `value` deletes the key).
 *
 * Order: `scene.entities` order is the sibling order (the hierarchy shows children in array
 * order), so positions are final indices in `scene.entities`.
 */
import { materialFilesProblem, meshMaterialRefOf } from './material-ref';
import { sceneRegistry } from './core';
import { KIND_KEY, type SceneRegistry } from './registry';
import { primaryComponent } from './role';
import type { Entity, Scene } from './types';
import {
  ACTOR_GONE,
  entitiesProblem,
  entityProblem,
  isJson,
  isPlainObject,
  cycleProblem,
  sdfMapFilesProblem,
  sdfMapOf,
} from './validate';

/**
 * Keys from the entity root, e.g. `['transform', 't', 1]`, `['components', 'c-abc', 'data',
 * 'distance']`. SA01: a string key into an array addresses the item whose `id` is that string (a
 * component by its stable id: the path survives reordering); a number is an index.
 */
export type ScenePath = readonly (string | number)[];

export type SceneOp =
  /**
   * Set the value at `path` inside entity `id` (a new key may be created in an object; array
   * elements by index only replaced). `value` absent / undefined = delete the key (clear
   * `source`). `id` and `parent` cannot be set (reparent moves). SA01, list items by id: a last
   * key that is an id no item of the array has appends `value` (an object whose `id` is that key:
   * add a component, `['components', 'c-new']`); with no value it removes that item (remove a
   * component); its inverse puts the whole list back (the item in its place).
   */
  | { op: 'set'; id: string; path: ScenePath; value?: unknown }
  /**
   * Add entities (a batch: a parent and its children may come together). `at[i]` = the final
   * index of `entities[i]` in `scene.entities`, strictly ascending; default: appended in order.
   */
  | { op: 'add'; entities: Entity[]; at?: number[] }
  /** Remove entity `id` and every descendant. */
  | { op: 'remove'; id: string }
  /** Move `id` under `parent` (null = root); `index` = its final index (default: unchanged). */
  | { op: 'reparent'; id: string; parent: string | null; index?: number };

export type SceneOpError = Error & { name: 'SceneOpError' };

export function createSceneOpError(message: string): SceneOpError {
  const e = new Error(message) as SceneOpError;
  e.name = 'SceneOpError';
  return e;
}

export function isSceneOpError(e: unknown): e is SceneOpError {
  return e instanceof Error && e.name === 'SceneOpError';
}

export interface SceneOpOptions {
  /** Ids taken elsewhere (the other layer): an `add` may not use them. */
  reserved?: (id: string) => boolean;
  /** The known types (default: the app-wide `sceneRegistry`). */
  registry?: SceneRegistry;
}

export interface SceneOpResult {
  scene: Scene;
  /** Ops that restore the previous scene, in apply order. */
  inverse: SceneOp[];
}

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const fail = (msg: string): never => {
  throw createSceneOpError(msg);
};

/** Deep copy of a JSON value (throws on anything that is not plain JSON). */
export function cloneJson<T>(v: T): T {
  if (v === undefined) return v;
  if (!isJson(v)) fail('value must be plain JSON (finite numbers, strings, arrays, objects)');
  return JSON.parse(JSON.stringify(v)) as T;
}

/** A deep copy of an op (a `set` without a value stays without one). Throws on non-JSON values. */
export function cloneSceneOp(op: SceneOp): SceneOp {
  switch (op.op) {
    case 'set':
      return op.value === undefined
        ? { op: 'set', id: op.id, path: [...op.path] }
        : { op: 'set', id: op.id, path: [...op.path], value: cloneJson(op.value) };
    case 'add':
      return op.at
        ? { op: 'add', entities: cloneJson(op.entities), at: [...op.at] }
        : { op: 'add', entities: cloneJson(op.entities) };
    default:
      return { ...op };
  }
}

function indexOfEntity(scene: Scene, id: string): number {
  const i = scene.entities.findIndex((e) => e.id === id);
  if (i < 0) fail(`no entity ${id}`);
  return i;
}

function checkKey(key: string | number): void {
  if (typeof key === 'string' && FORBIDDEN_KEYS.has(key)) fail(`forbidden key ${key}`);
}

/** The index of the item whose `id` is `id` in `arr`, or -1 (SA01 id addressing). */
const itemIndex = (arr: readonly unknown[], id: string): number =>
  arr.findIndex((x) => isPlainObject(x) && x['id'] === id);

/** The value at `path` (undefined when the LAST key is absent; throws on a missing container). */
function getIn(node: unknown, path: ScenePath): unknown {
  let cur = node;
  for (let i = 0; i < path.length; i++) {
    const key = path[i]!;
    checkKey(key);
    if (Array.isArray(cur)) {
      if (typeof key === 'string') {
        const k = itemIndex(cur, key);
        if (k < 0) {
          if (i === path.length - 1) return undefined;
          fail(`no item with id ${key} at ${path.slice(0, i).join('.')}`);
        }
        cur = cur[k];
        continue;
      }
      if (!Number.isInteger(key) || key < 0 || key >= cur.length)
        fail(`index ${String(key)} out of range at ${path.slice(0, i).join('.')}`);
      cur = cur[key];
    } else if (isPlainObject(cur)) {
      if (typeof key !== 'string') fail(`numeric key into an object at ${path.join('.')}`);
      if (!Object.prototype.hasOwnProperty.call(cur, key)) {
        if (i === path.length - 1) return undefined;
        fail(`no ${path.slice(0, i + 1).join('.')}`);
      }
      cur = cur[key as string];
    } else fail(`not a container at ${path.slice(0, i).join('.')}`);
  }
  return cur;
}

/** A copy of `node` with `path` set (copy along the path only). */
function setIn(node: unknown, path: ScenePath, i: number, value: unknown): unknown {
  const key = path[i]!;
  const last = i === path.length - 1;
  if (Array.isArray(node)) {
    const copy = node.slice();
    if (typeof key === 'string') {
      const k = itemIndex(node, key);
      if (last) {
        if (value === undefined) {
          if (k < 0) fail(`no item with id ${key} at ${path.slice(0, i).join('.')}`);
          copy.splice(k, 1);
        } else {
          if (!isPlainObject(value) || value['id'] !== key)
            fail(`the item set at ${path.join('.')} must be an object with id ${key}`);
          if (k < 0) copy.push(value);
          else copy[k] = value;
        }
      } else copy[k] = setIn(node[k], path, i + 1, value);
      return copy;
    }
    if (last && value === undefined) fail('array elements cannot be deleted by index');
    copy[key] = last ? value : setIn(node[key], path, i + 1, value);
    return copy;
  }
  const obj = node as Record<string, unknown>;
  const copy: Record<string, unknown> = { ...obj };
  if (last) {
    if (value === undefined) delete copy[key as string];
    else copy[key as string] = value;
  } else copy[key as string] = setIn(obj[key as string], path, i + 1, value);
  return copy;
}

/**
 * A401 / V604 (decisions 0015 "Unknown types", 0024 A "Missing types"): a Missing component (type
 * not registered) is only removed or put back whole (`set ['components', <id>]`, or the whole list
 * as undo of its removal does), never edited inside (but for its `data.enabled` flag, SA05b); and
 * a primary component is not added to an entity that holds a Missing one (the extension may load
 * later and the entity would have two roles). V604 "Kinds": a component's `kind` is never written
 * alone (switching the kind replaces the whole data: each kind has its own required keys).
 */
function missingProblem(
  before: Entity,
  next: Entity,
  path: ScenePath,
  registry: SceneRegistry,
): string | null {
  if (path[0] !== 'components') return null;
  if (
    Array.isArray(next.components) &&
    Array.isArray(before.components) &&
    next.components.every((c) => isPlainObject(c))
  ) {
    // the primary comes or goes (the undo of a removal too, so a remove is refused as well)
    const had = primaryComponent(before, registry) !== undefined;
    const has = primaryComponent(next, registry) !== undefined;
    const missingType =
      had !== has
        ? (has ? next : before).components.find((c) => !registry.components.has(c.type))?.type
        : undefined;
    if (missingType !== undefined)
      return `${before.id} has a Missing component ${missingType} (type not loaded): remove it before ${has ? 'adding' : 'removing'} a primary component`;
  }
  const missing = (c: unknown): string | null =>
    isPlainObject(c) && typeof c['type'] === 'string' && !registry.components.has(c['type'])
      ? c['type']
      : null;
  const prevList: unknown[] = Array.isArray(before.components) ? before.components : [];
  // V6R01 (the v5 rule "a set that turns a known actor into a Missing one is refused"): a known
  // component never gets an unregistered type, or it would lock itself as Missing
  if (Array.isArray(next.components)) {
    for (const item of next.components as unknown[]) {
      const type = missing(item);
      if (type === null) continue;
      const id = (item as { id?: unknown }).id;
      const was = typeof id === 'string' ? prevList[itemIndex(prevList, id)] : undefined;
      if (isPlainObject(was) && typeof was['type'] === 'string' && missing(was) === null)
        return `component ${id} would become Missing (${type} is not a registered type)`;
    }
  }
  if (path.length > 2) {
    const key = path[1]!;
    const item = typeof key === 'string' ? prevList[itemIndex(prevList, key)] : prevList[key];
    const kinded =
      isPlainObject(item) &&
      typeof item['type'] === 'string' &&
      (registry.components.get(item['type'])?.kinds.length ?? 0) > 0;
    if (kinded && path.length === 4 && path[2] === 'data' && path[3] === KIND_KEY)
      return `${String(key)}.data.kind cannot be written alone: switching the kind replaces the whole component data (set components.${String(key)}.data)`;
    const type = missing(item);
    // SA05b: `data.enabled` is generic to every component (a boolean, or removed: the undo), so a Missing one is
    // switched on / off too (the runner still runs a script the editor does not know)
    const enabledFlag =
      path.length === 4 && path[2] === 'data' && path[3] === 'enabled' && typeof key === 'string';
    if (
      type !== null &&
      !(enabledFlag && [undefined, true, false].includes(getIn(next, path) as boolean | undefined))
    )
      return `component ${type} is Missing (type not loaded): it can only be removed`;
    return null;
  }
  // a whole item / the whole list: a Missing item may go, come (back) whole or stay unchanged
  const nextList: unknown[] = Array.isArray(next.components) ? next.components : [];
  for (const item of nextList) {
    const type = missing(item);
    if (type === null) continue;
    const was = prevList[itemIndex(prevList, String((item as { id?: unknown }).id))];
    const known = path.length === 2 && path[1] === (item as { id?: unknown }).id;
    if (
      was !== undefined &&
      JSON.stringify(was) !== JSON.stringify(item) &&
      !(known && sameButEnabled(was, item))
    )
      return `component ${type} is Missing (type not loaded): it can only be removed`;
  }
  return null;
}

/**
 * RV01: a whole-item set on an existing Missing component restores only what undo needs: the
 * same id and type, the same data but for the `enabled` flag (what the inverse of the flag's set
 * puts back). Anything else would edit the Missing component's data.
 */
function sameButEnabled(was: unknown, item: unknown): boolean {
  if (!isPlainObject(was) || !isPlainObject(item)) return false;
  if (was['id'] !== item['id'] || was['type'] !== item['type']) return false;
  if (!isPlainObject(was['data']) || !isPlainObject(item['data'])) return false;
  const strip = (d: Record<string, unknown>) => {
    const rest = { ...d };
    delete rest['enabled'];
    return JSON.stringify(rest);
  };
  return strip(was['data']) === strip(item['data']);
}

function applySet(
  scene: Scene,
  op: Extract<SceneOp, { op: 'set' }>,
  opts: SceneOpOptions,
): SceneOpResult {
  const { id, path } = op;
  const registry = opts.registry ?? sceneRegistry;
  if (!Array.isArray(path) || path.length === 0) fail('set: empty path');
  if (path[0] === 'id' || path[0] === 'parent')
    fail(`set: ${String(path[0])} cannot be set (reparent moves an entity)`);
  if (path[0] === 'actor') fail(`set ${path.join('.')}: ${ACTOR_GONE}`);
  const i = indexOfEntity(scene, id);
  const before = scene.entities[i]!;
  const prev = getIn(before, path);
  const value = cloneJson(op.value);
  const next = setIn(before, path, 0, value) as Entity;
  const problem = missingProblem(before, next, path, registry) ?? entityProblem(next, registry);
  if (problem) fail(`set ${path.join('.')}: ${problem}`);
  const entities = scene.entities.slice();
  entities[i] = next;
  // R415: a set that changes a map file may be the scene's 17th distinct one (R411 cap)
  if (sdfMapOf(next) !== sdfMapOf(before)) {
    const maps = sdfMapFilesProblem(entities);
    if (maps) fail(`set ${path.join('.')}: ${maps}`);
  }
  if (meshMaterialRefOf(next) !== meshMaterialRefOf(before)) {
    const materials = materialFilesProblem(entities);
    if (materials) fail(`set ${path.join('.')}: ${materials}`);
  }
  // SA01: removing a list item by id is undone by putting the whole list back (the item in place)
  const parentPath = path.slice(0, -1);
  const removedItem =
    value === undefined &&
    prev !== undefined &&
    typeof path[path.length - 1] === 'string' &&
    Array.isArray(getIn(before, parentPath));
  const inverse: SceneOp = removedItem
    ? { op: 'set', id, path: parentPath, value: cloneJson(getIn(before, parentPath)) }
    : prev === undefined
      ? { op: 'set', id, path: [...path] }
      : { op: 'set', id, path: [...path], value: cloneJson(prev) };
  return { scene: { ...scene, entities }, inverse: [inverse] };
}

function applyAdd(
  scene: Scene,
  op: Extract<SceneOp, { op: 'add' }>,
  opts: SceneOpOptions,
): SceneOpResult {
  const added = op.entities;
  if (!Array.isArray(added) || added.length === 0) fail('add: no entities');
  const total = scene.entities.length + added.length;
  const at = op.at ?? added.map((_, k) => scene.entities.length + k);
  if (at.length !== added.length) fail('add: one index per entity');
  for (let k = 0; k < at.length; k++) {
    const x = at[k]!;
    if (!Number.isInteger(x) || x < 0 || x >= total) fail(`add: index ${x} out of range`);
    if (k > 0 && x <= at[k - 1]!) fail('add: indices must be strictly ascending');
  }
  const registry = opts.registry ?? sceneRegistry;
  const copies = added.map((e) => {
    const p = entityProblem(e, registry);
    if (p) fail(`add: ${p}`);
    return cloneJson(e);
  });
  const entities = scene.entities.slice();
  for (let k = 0; k < copies.length; k++) entities.splice(at[k]!, 0, copies[k]!);
  const problem = entitiesProblem(entities, opts.reserved, registry);
  if (problem) fail(`add: ${problem.replace('duplicate entity id', 'entity id already exists:')}`);
  // inverse: remove each batch root (its batch children go with it; nothing else can be under a new id)
  const batch = new Set(copies.map((e) => e.id));
  const inverse: SceneOp[] = copies
    .filter((e) => e.parent === null || !batch.has(e.parent))
    .map((e) => ({ op: 'remove', id: e.id }));
  return { scene: { ...scene, entities }, inverse };
}

/** Ids of `id` and all its descendants. */
export function subtreeIds(scene: Scene, id: string): Set<string> {
  const children = new Map<string, string[]>();
  for (const e of scene.entities) {
    if (e.parent === null) continue;
    const list = children.get(e.parent);
    if (list) list.push(e.id);
    else children.set(e.parent, [e.id]);
  }
  const out = new Set<string>();
  const stack = [id];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (out.has(cur)) continue;
    out.add(cur);
    for (const c of children.get(cur) ?? []) stack.push(c);
  }
  return out;
}

function applyRemove(scene: Scene, op: Extract<SceneOp, { op: 'remove' }>): SceneOpResult {
  indexOfEntity(scene, op.id);
  const gone = subtreeIds(scene, op.id);
  const removed: Entity[] = [];
  const at: number[] = [];
  const entities: Entity[] = [];
  scene.entities.forEach((e, i) => {
    if (gone.has(e.id)) {
      removed.push(e);
      at.push(i);
    } else entities.push(e);
  });
  return {
    scene: { ...scene, entities },
    inverse: [{ op: 'add', entities: removed.map((e) => cloneJson(e)), at }],
  };
}

function applyReparent(scene: Scene, op: Extract<SceneOp, { op: 'reparent' }>): SceneOpResult {
  const from = indexOfEntity(scene, op.id);
  const entity = scene.entities[from]!;
  const parent = op.parent;
  if (parent !== null) {
    if (parent === op.id) fail(`reparent: ${op.id} cannot be its own parent`);
    indexOfEntity(scene, parent);
    if (subtreeIds(scene, op.id).has(parent))
      fail(`reparent: ${parent} is inside ${op.id} (would make a cycle)`);
  }
  const to = op.index ?? from;
  if (!Number.isInteger(to) || to < 0 || to >= scene.entities.length)
    fail(`reparent: index ${to} out of range`);
  const entities = scene.entities.slice();
  entities.splice(from, 1);
  entities.splice(to, 0, { ...entity, parent });
  // belt and braces: the checks above already rule a cycle out
  const parentOf = new Map(entities.map((e) => [e.id, e.parent] as const));
  const cycle = cycleProblem(parentOf);
  if (cycle) fail(`reparent: ${cycle}`);
  return {
    scene: { ...scene, entities },
    inverse: [{ op: 'reparent', id: op.id, parent: entity.parent, index: from }],
  };
}

/** Apply one op (see the module comment). Throws `SceneOpError`; `scene` is never mutated. */
export function applySceneOp(scene: Scene, op: SceneOp, opts: SceneOpOptions = {}): SceneOpResult {
  if (!isPlainObject(op)) fail('op must be an object');
  switch (op.op) {
    case 'set':
      return applySet(scene, op, opts);
    case 'add':
      return applyAdd(scene, op, opts);
    case 'remove':
      return applyRemove(scene, op);
    case 'reparent':
      return applyReparent(scene, op);
    default:
      return fail(`unknown op ${String((op as { op?: unknown }).op)}`);
  }
}

/**
 * Apply ops in order, all or nothing. `inverse` undoes the whole list (apply it in order);
 * `entries` pairs each op with its own inverse (the history keeps them for coalescing).
 */
export function applySceneOps(
  scene: Scene,
  ops: readonly SceneOp[],
  opts: SceneOpOptions = {},
): SceneOpResult & { entries: { op: SceneOp; inverse: SceneOp[] }[] } {
  let cur = scene;
  const entries: { op: SceneOp; inverse: SceneOp[] }[] = [];
  for (const op of ops) {
    const r = applySceneOp(cur, op, opts);
    cur = r.scene;
    entries.push({ op, inverse: r.inverse });
  }
  const inverse = entries
    .slice()
    .reverse()
    .flatMap((e) => e.inverse);
  return { scene: cur, inverse, entries };
}

/** Structural equality of two JSON values (object key order ignored). */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((x, i) => sameJson(x, b[i]));
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((k) => Object.prototype.hasOwnProperty.call(b, k) && sameJson(a[k], b[k]))
  );
}

/**
 * AF1: `ops` without the `set`s that change nothing (the value there is the same already, or the
 * key to delete is absent), judged in order on `scene`. Throws `SceneOpError` as `applySceneOps`.
 */
export function changingSceneOps(
  scene: Scene,
  ops: readonly SceneOp[],
  opts: SceneOpOptions = {},
): SceneOp[] {
  let cur = scene;
  return ops.filter((op) => {
    const next = applySceneOp(cur, op, opts).scene;
    const same =
      op.op === 'set' &&
      sameJson(
        getIn(
          cur.entities.find((e) => e.id === op.id),
          op.path,
        ),
        op.value,
      );
    if (!same) cur = next;
    return !same;
  });
}

export type SceneOpsProblem = {
  /**
   * Where the problem is, as segments rooted at the params, e.g. `['ops', 2, 'path']` (the
   * external API reports it as `data.path`; numbers are indexes).
   */
  path: (string | number)[];
  message: string;
};

const isPathKey = (k: unknown): boolean =>
  typeof k === 'string' || (typeof k === 'number' && Number.isInteger(k) && k >= 0);

/** The keys each op takes. */
const OP_KEYS: Record<SceneOp['op'], readonly string[]> = {
  set: ['op', 'id', 'path', 'value'],
  add: ['op', 'entities', 'at'],
  remove: ['op', 'id'],
  reparent: ['op', 'id', 'parent', 'index'],
};

function opShapeProblem(op: unknown, at: (string | number)[]): SceneOpsProblem | null {
  const bad = (sub: string, message: string): SceneOpsProblem => ({
    path: sub ? [...at, sub] : at,
    message,
  });
  if (!isPlainObject(op)) return bad('', 'an op must be an object');
  const o = op as Record<string, unknown>;
  // a mistyped key (`val`) would be another edit: a set without `value` deletes the key
  const kind = o['op'];
  if (typeof kind === 'string' && Object.prototype.hasOwnProperty.call(OP_KEYS, kind)) {
    const keys = OP_KEYS[kind as SceneOp['op']];
    const extra = Object.keys(o).find((k) => !keys.includes(k));
    if (extra !== undefined)
      return bad(extra, `${kind} does not take "${extra}" (keys: ${keys.join(', ')})`);
  }
  switch (o['op']) {
    case 'set':
      if (typeof o['id'] !== 'string') return bad('id', 'id must be a string');
      if (!Array.isArray(o['path']) || o['path'].length === 0 || !o['path'].every(isPathKey))
        return bad(
          'path',
          'path must be a non-empty array of keys (strings / non-negative integers)',
        );
      return null;
    case 'add':
      if (!Array.isArray(o['entities']) || o['entities'].length === 0)
        return bad('entities', 'entities must be a non-empty array');
      if (
        o['at'] !== undefined &&
        (!Array.isArray(o['at']) || !o['at'].every((x) => Number.isInteger(x)))
      )
        return bad('at', 'at must be an array of integers');
      return null;
    case 'remove':
      return typeof o['id'] === 'string' ? null : bad('id', 'id must be a string');
    case 'reparent':
      if (typeof o['id'] !== 'string') return bad('id', 'id must be a string');
      if (o['parent'] !== null && typeof o['parent'] !== 'string')
        return bad('parent', 'parent must be an entity id or null');
      if (o['index'] !== undefined && !Number.isInteger(o['index']))
        return bad('index', 'index must be an integer');
      return null;
    default:
      return bad('op', `unknown op ${JSON.stringify(o['op'])} (set / add / remove / reparent)`);
  }
}

/**
 * The shape of an op list that came from outside (the external API): a non-empty array of
 * well-formed ops. Whether the ops apply to a scene (known ids, valid values, caps) is the
 * applier's call (`applySceneOps` throws `SceneOpError`). Null when the shape is fine.
 */
export function sceneOpsShapeProblem(ops: unknown): SceneOpsProblem | null {
  if (!Array.isArray(ops)) return { path: ['ops'], message: 'ops must be an array' };
  if (ops.length === 0) return { path: ['ops'], message: 'ops must not be empty' };
  for (let i = 0; i < ops.length; i++) {
    const p = opShapeProblem(ops[i], ['ops', i]);
    if (p) return p;
  }
  return null;
}
