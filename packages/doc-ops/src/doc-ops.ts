/**
 * Generic JSON document ops (decision 0029 §1). Nothing here knows timelines: a second document
 * kind (e.g. node graphs) can take this file and `doc-history.ts` as they are, so this file
 * imports nothing (fixed by a test).
 *
 * A path starts at the document root. A string segment into an array addresses the item whose
 * `id` is that string (the path survives reordering); a number into an array is an index; into
 * an object, a segment is a key (strings only).
 *
 * - `set {path, value}` replaces the value at `path` (or creates an object key). `path: []`
 *   replaces the whole document (outside-change takeover only; callers taking ops from users
 *   refuse it). An array item addressed by id must keep that id. A value deep-equal to the one
 *   there changes nothing: like `test`, it is not in the normalized ops / inverse.
 * - `insert {path, index?, value}` inserts into the array at `path` (default: appended).
 * - `remove {path}` removes an array item or an object key: the only delete.
 * - `test {path, value?}` changes nothing: the batch fails unless the value at `path` is
 *   deep-equal to `value` (without `value`: unless `path` does not resolve). A precondition for
 *   ops built from a copy that may be stale (G-R1 F7). Not in the normalized ops / inverse.
 *
 * Pure and immutable: the input document is never changed; the result shares every untouched
 * subtree with it (`===`). Documents must be treated as immutable by everyone holding them.
 * `applyDocOps` returns the ops that undo the change (applied to the result, in order) and the
 * normalized ops (values copied, insert indices resolved) that reproduce it on a mirror.
 */

export type DocPath = readonly (string | number)[];

export type DocOp =
  | { op: 'set'; path: DocPath; value: unknown }
  | { op: 'insert'; path: DocPath; index?: number; value: unknown }
  | { op: 'remove'; path: DocPath }
  | { op: 'test'; path: DocPath; value?: unknown };

/** Why op `opIndex` did not apply; `path` is the prefix of the op's path that failed. */
export type DocOpError = { opIndex: number; path: DocPath; message: string };

export type DocOpsResult =
  | {
      ok: true;
      doc: unknown;
      /** Ops that restore the input document from `doc`, in apply order. */
      inverse: DocOp[];
      /** The applied ops, normalized: values copied, every insert has its index. */
      ops: DocOp[];
    }
  | { ok: false; error: DocOpError };

export type DocOpsOptions = {
  /**
   * The op values are owned, immutable JSON (undo / redo replays, a freshly parsed file): they
   * are used as they are, without the JSON check and copy.
   */
  trusted?: boolean;
};

type Obj = Record<string, unknown>;
type Container = unknown[] | Obj;
type Fail = { path: DocPath; message: string };

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

const isObj = (v: unknown): v is Obj => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const p = Object.getPrototypeOf(v) as unknown;
  return p === Object.prototype || p === null;
};
const hasOwn = (o: Obj, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const idOf = (v: unknown): string | undefined =>
  isObj(v) && typeof v['id'] === 'string' ? v['id'] : undefined;
const isIndex = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0;

/**
 * Resolve one segment inside `node`: the array index or object key it denotes, or a message.
 * `create` lets an object key not exist yet (the last segment of a `set`).
 */
function resolveSegment(
  node: unknown,
  seg: string | number,
  create: boolean,
): { key: number | string } | { message: string } {
  if (Array.isArray(node)) {
    if (typeof seg === 'number') {
      if (!isIndex(seg) || seg >= node.length)
        return { message: `index ${seg} is out of range (array of ${node.length})` };
      return { key: seg };
    }
    const i = node.findIndex((item) => idOf(item) === seg);
    return i < 0 ? { message: `no item with id ${JSON.stringify(seg)}` } : { key: i };
  }
  if (isObj(node)) {
    if (typeof seg !== 'string') return { message: 'a number cannot address an object key' };
    if (FORBIDDEN_KEYS.has(seg)) return { message: `key ${JSON.stringify(seg)} is not allowed` };
    if (!create && !hasOwn(node, seg)) return { message: `no key ${JSON.stringify(seg)}` };
    return { key: seg };
  }
  return { message: 'not an object or array' };
}

/** Copy and check a JSON value; a message on anything that is not plain JSON. */
function cloneJson(v: unknown): { value: unknown } | { message: string } {
  try {
    return { value: cloneRec(v) };
  } catch (e) {
    return { message: e instanceof Error ? e.message : String(e) };
  }
}

function cloneRec(v: unknown): unknown {
  switch (typeof v) {
    case 'string':
    case 'boolean':
      return v;
    case 'number':
      if (!Number.isFinite(v)) throw new Error('value must be JSON (finite numbers only)');
      return v;
    case 'object': {
      if (v === null) return v;
      if (Array.isArray(v)) return v.map(cloneRec);
      if (!isObj(v)) throw new Error('value must be JSON (plain objects only)');
      const out: Obj = {};
      for (const k of Object.keys(v)) {
        if (k === '__proto__') throw new Error('value must not have a "__proto__" key');
        out[k] = cloneRec(v[k]);
      }
      return out;
    }
    default:
      throw new Error(`value must be JSON (got ${typeof v}); remove deletes`);
  }
}

/** A sibling (other than index `except`) already has the id of `value`. */
function duplicateId(arr: readonly unknown[], value: unknown, except: number): string | undefined {
  const id = idOf(value);
  if (id === undefined) return undefined;
  for (let i = 0; i < arr.length; i++) if (i !== except && idOf(arr[i]) === id) return id;
  return undefined;
}

type Applied = { doc: unknown; inverse: DocOp[]; op: DocOp | null } | Fail;

/** Structural equality of two JSON values (objects by own keys, order ignored). */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    return a.length === bb.length && a.every((v, i) => jsonEqual(v, bb[i]));
  }
  const ao = a as Obj;
  const bo = b as Obj;
  const ak = Object.keys(ao);
  if (ak.length !== Object.keys(bo).length) return false;
  return ak.every((k) => hasOwn(bo, k) && jsonEqual(ao[k], bo[k]));
}

/** `node` has `key` with a value deep-equal to `value`. */
const holdsEqual = (node: Container, key: string | number, value: unknown): boolean =>
  (Array.isArray(node) || hasOwn(node, key as string)) &&
  jsonEqual((node as Obj)[key as string], value);

/** `test {path, value?}`: the document unchanged, or why the precondition fails. */
function testOne(doc: unknown, op: { path: DocPath; value?: unknown }): Applied {
  let node: unknown = doc;
  let found = true;
  for (const seg of op.path) {
    const r = resolveSegment(node, seg, false);
    if ('message' in r) {
      found = false;
      break;
    }
    node = (node as Obj)[r.key as string];
  }
  if (op.value === undefined)
    return found
      ? { path: op.path, message: 'test: the path exists' }
      : { doc, inverse: [], op: null };
  if (!found || !jsonEqual(node, op.value))
    return { path: op.path, message: 'test: the value at the path differs (the document changed)' };
  return { doc, inverse: [], op: null };
}

function applyOne(doc: unknown, op: DocOp, trusted: boolean): Applied {
  if (typeof op !== 'object' || op === null || !Array.isArray(op.path))
    return { path: [], message: 'an op needs a path array' };
  const path = op.path;
  for (let i = 0; i < path.length; i++) {
    const s = path[i];
    if (typeof s !== 'string' && typeof s !== 'number')
      return { path: path.slice(0, i + 1), message: 'a path segment must be a string or number' };
  }
  if (op.op === 'test') return testOne(doc, op);
  if (op.op !== 'set' && op.op !== 'insert' && op.op !== 'remove')
    return { path, message: `unknown op ${JSON.stringify((op as { op: unknown }).op)}` };

  let value: unknown;
  if (op.op !== 'remove') {
    if (trusted) value = op.value;
    else {
      const c = cloneJson(op.value);
      if ('message' in c) return { path, message: c.message };
      value = c.value;
    }
  }

  // The containers along the path, each with the key of the next one inside it.
  const isSetOrRemove = op.op !== 'insert';
  const walkLen = isSetOrRemove ? path.length - 1 : path.length;
  if (isSetOrRemove && path.length === 0) {
    if (op.op === 'remove') return { path, message: 'the root cannot be removed' };
    return {
      doc: value,
      inverse: [{ op: 'set', path: [], value: doc }],
      op: { op: 'set', path: [], value },
    };
  }
  const chain: { node: Container; key: number | string }[] = [];
  let node: unknown = doc;
  for (let i = 0; i < walkLen; i++) {
    const r = resolveSegment(node, path[i]!, false);
    if ('message' in r) return { path: path.slice(0, i + 1), message: r.message };
    chain.push({ node: node as Container, key: r.key });
    node = (node as Obj)[r.key as string];
  }

  let leaf: Container;
  let inverse: DocOp;
  let normalized: DocOp = op.op === 'remove' ? { op: 'remove', path } : { ...op, value };
  if (op.op === 'insert') {
    if (!Array.isArray(node)) return { path, message: 'insert needs an array' };
    const index = op.index ?? node.length;
    if (!isIndex(index) || index > node.length)
      return {
        path,
        message: `insert index ${String(op.index)} is out of range (0..${node.length})`,
      };
    const dup = duplicateId(node, value, -1);
    if (dup !== undefined)
      return { path, message: `an item with id ${JSON.stringify(dup)} exists` };
    const arr = node.slice();
    arr.splice(index, 0, value);
    leaf = arr;
    inverse = { op: 'remove', path: [...path, index] };
    normalized = { op: 'insert', path, index, value };
  } else {
    const seg = path[path.length - 1]!;
    const r = resolveSegment(node, seg, op.op === 'set');
    if ('message' in r) return { path, message: r.message };
    const parentPath = path.slice(0, -1);
    // the equal value sits there already, so the id rules below hold for it
    if (op.op === 'set' && !trusted && holdsEqual(node as Container, r.key, value))
      return { doc, inverse: [], op: null };
    if (Array.isArray(node)) {
      const i = r.key as number;
      const old = node[i];
      const arr = node.slice();
      if (op.op === 'set') {
        if (typeof seg === 'string' && idOf(value) !== seg)
          return { path, message: `an item addressed by id must keep id ${JSON.stringify(seg)}` };
        const dup = duplicateId(node, value, i);
        if (dup !== undefined)
          return { path, message: `an item with id ${JSON.stringify(dup)} exists` };
        arr[i] = value;
        inverse = { op: 'set', path, value: old };
      } else {
        arr.splice(i, 1);
        inverse = { op: 'insert', path: parentPath, index: i, value: old };
      }
      leaf = arr;
    } else {
      const o = node as Obj;
      const k = r.key as string;
      const existed = hasOwn(o, k);
      const copy: Obj = { ...o };
      if (op.op === 'set') {
        copy[k] = value;
        inverse = existed ? { op: 'set', path, value: o[k] } : { op: 'remove', path };
      } else {
        delete copy[k];
        inverse = { op: 'set', path, value: o[k] };
      }
      leaf = copy;
    }
  }

  // Rebuild the containers along the path (copy on write).
  let child: unknown = leaf;
  for (let i = chain.length - 1; i >= 0; i--) {
    const { node: parent, key } = chain[i]!;
    if (Array.isArray(parent)) {
      const a = parent.slice();
      a[key as number] = child;
      child = a;
    } else child = { ...parent, [key]: child };
  }
  return { doc: child, inverse: [inverse], op: normalized };
}

/**
 * Apply `ops` in order. All or nothing: the first op that does not apply rejects the batch with
 * its index and path, and the input document is returned to no one changed.
 */
export function applyDocOps(
  doc: unknown,
  ops: readonly DocOp[],
  options: DocOpsOptions = {},
): DocOpsResult {
  const trusted = options.trusted === true;
  const inverses: DocOp[][] = [];
  const normalized: DocOp[] = [];
  let cur = doc;
  for (let i = 0; i < ops.length; i++) {
    const r = applyOne(cur, ops[i]!, trusted);
    if (!('doc' in r))
      return { ok: false, error: { opIndex: i, path: r.path, message: r.message } };
    cur = r.doc;
    inverses.push(r.inverse);
    if (r.op) normalized.push(r.op);
  }
  const inverse: DocOp[] = [];
  for (let i = inverses.length - 1; i >= 0; i--) inverse.push(...inverses[i]!);
  return { ok: true, doc: cur, inverse, ops: normalized };
}

const sizeCache = new WeakMap<object, number>();

/**
 * A cheap estimate of the memory a JSON value holds, in bytes (strings as UTF-16, 8 per number
 * and reference, a small overhead per array / object). Objects are measured once (documents are
 * immutable), so measuring a shared subtree again costs nothing.
 */
export function estimateJsonBytes(v: unknown): number {
  if (typeof v === 'string') return 16 + 2 * v.length;
  if (typeof v !== 'object' || v === null) return 8;
  const cached = sizeCache.get(v);
  if (cached !== undefined) return cached;
  let n = 32;
  if (Array.isArray(v)) for (const x of v) n += 8 + estimateJsonBytes(x);
  else for (const k of Object.keys(v)) n += 16 + 2 * k.length + estimateJsonBytes((v as Obj)[k]);
  sizeCache.set(v, n);
  return n;
}

/** The estimated bytes the values inside `ops` hold. */
export function estimateDocOpsBytes(ops: readonly DocOp[]): number {
  let n = 0;
  for (const op of ops)
    n += 32 + 8 * op.path.length + ('value' in op ? estimateJsonBytes(op.value) : 0);
  return n;
}
