/**
 * The params the document methods share (`vfx.*`, `post.*`): shape checks that throw `invalid` with
 * `data.path`. Pure.
 */
import type { DocOp } from '@render-riff/timeline';
import { createApiError } from '../../../../shared/api/protocol';

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export const bad = (message: string, path: (string | number)[]) =>
  createApiError('invalid', message, { path });

export function nameOf(p: unknown): string {
  const name = isRecord(p) ? p['name'] : undefined;
  if (typeof name !== 'string' || name === '') throw bad('expected {name}', ['name']);
  return name;
}

/** The keys each op takes. */
const OP_KEYS: Record<DocOp['op'], readonly string[]> = {
  set: ['op', 'path', 'value'],
  insert: ['op', 'path', 'index', 'value'],
  remove: ['op', 'path'],
  test: ['op', 'path', 'value'],
};

/** The ops of an `apply` / `check` call; throws `invalid` + `data.path`. */
export function parseDocOps(raw: unknown, max: number): DocOp[] {
  if (!Array.isArray(raw) || raw.length === 0) throw bad('ops must be a non-empty array', ['ops']);
  if (raw.length > max) throw bad(`at most ${max} ops per call (got ${raw.length})`, ['ops']);
  return raw.map((o: unknown, i): DocOp => {
    if (!isRecord(o)) throw bad('an op must be an object {op, path, ...}', ['ops', i]);
    const kind = o['op'];
    if (kind !== 'set' && kind !== 'insert' && kind !== 'remove' && kind !== 'test')
      throw bad('op must be "set", "insert", "remove" or "test"', ['ops', i, 'op']);
    const path = o['path'];
    if (
      !Array.isArray(path) ||
      path.length === 0 ||
      !path.every((k) => typeof k === 'string' || (Number.isInteger(k) && (k as number) >= 0))
    )
      throw bad('path must be a non-empty list of ids (strings) and indices (integers >= 0)', [
        'ops',
        i,
        'path',
      ]);
    // a mistyped key (`at` for `index`) would be another edit
    const keys = OP_KEYS[kind];
    const extra = Object.keys(o).find((k) => !keys.includes(k));
    if (extra !== undefined)
      throw bad(`${kind} does not take "${extra}" (keys: ${keys.join(', ')})`, ['ops', i, extra]);
    if (kind !== 'remove' && kind !== 'test' && !('value' in o))
      throw bad(`${kind} needs a value`, ['ops', i, 'value']);
    return o as unknown as DocOp;
  });
}

/** The optional undo step name of an `apply`. */
export function parseLabel(raw: unknown, max: number): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || raw.trim() === '' || raw.length > max)
    throw bad(`label must be a non-empty string of at most ${max} characters`, ['label']);
  return raw;
}
