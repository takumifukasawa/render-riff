/**
 * SA07 (decision 0022 C "Keep this value", decision 0023): values chosen during Play that are
 * written to the AUTHORED scene when Play stops. A mark is an entity id + a scene path (the path of
 * a `set` op: a transform tuple, a component's data key (the primary's too) or its whole data).
 * On Stop `keptOps` reads each marked value from the scene as it was shown last (the Play copy
 * with the scripts' override patch applied: for a script-driven value the effective value, for
 * any other the Play-time edit) and returns `set` ops against the authored scene; the editor
 * applies them as ONE undoable transaction. Marks that no longer apply (the entity or component
 * was added / removed in Play, the path is not in the authored scene) are skipped and reported.
 *
 * Plain data + functions.
 */
import {
  applySceneOp,
  SceneOpError,
  type SceneOpOptions,
  type SceneOp,
  type ScenePath,
} from './ops';
import type { Entity, Scene } from './types';
import { isPlainObject } from './checks';

export type KeepMark = { id: string; path: ScenePath };

export const sameKeepMark = (a: KeepMark, b: KeepMark): boolean =>
  a.id === b.id && a.path.length === b.path.length && a.path.every((k, i) => k === b.path[i]);

export const isKept = (marks: readonly KeepMark[], m: KeepMark): boolean =>
  marks.some((x) => sameKeepMark(x, m));

/**
 * The marks with `m` added (`keep` true), removed (false) or flipped (absent). The same array
 * when nothing changes.
 */
export function withKeepMark(
  marks: readonly KeepMark[],
  m: KeepMark,
  keep?: boolean,
): readonly KeepMark[] {
  const has = isKept(marks, m);
  const want = keep ?? !has;
  if (want === has) return marks;
  return want
    ? [...marks, { id: m.id, path: [...m.path] }]
    : marks.filter((x) => !sameKeepMark(x, m));
}

/** The value at `path` inside `e` (`found` false when a key / container is absent). */
export function readEntityPath(e: Entity, path: ScenePath): { found: boolean; value?: unknown } {
  let cur: unknown = e;
  for (const key of path) {
    if (Array.isArray(cur)) {
      const item =
        typeof key === 'string'
          ? cur.find((x) => isPlainObject(x) && x['id'] === key)
          : (cur as unknown[])[key];
      if (item === undefined) return { found: false };
      cur = item;
    } else if (isPlainObject(cur) && typeof key === 'string') {
      if (!Object.prototype.hasOwnProperty.call(cur, key)) return { found: false };
      cur = cur[key];
    } else return { found: false };
  }
  return { found: true, value: cur };
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export type KeptOps = {
  /** `set` ops against the authored scene, in mark order (only values that differ). */
  ops: SceneOp[];
  /** Marks whose value was not written: the entity / path is gone or not valid in the authored scene. */
  skipped: KeepMark[];
};

/**
 * The ops that write the marked values of `played` into `authored`. Each op is checked against the
 * authored scene (applied in order on a scratch copy), so the returned list applies as a whole.
 */
export function keptOps(
  authored: Scene,
  played: Scene,
  marks: readonly KeepMark[],
  opts: SceneOpOptions = {},
): KeptOps {
  const ops: SceneOp[] = [];
  const skipped: KeepMark[] = [];
  let cur = authored;
  for (const m of marks) {
    const from = played.entities.find((e) => e.id === m.id);
    const to = cur.entities.find((e) => e.id === m.id);
    if (!from || !to) {
      skipped.push(m);
      continue;
    }
    const now = readEntityPath(from, m.path);
    const was = readEntityPath(to, m.path);
    if (now.found === was.found && (!now.found || same(now.value, was.value))) continue;
    const op: SceneOp = now.found
      ? { op: 'set', id: m.id, path: [...m.path], value: JSON.parse(JSON.stringify(now.value)) }
      : { op: 'set', id: m.id, path: [...m.path] };
    try {
      cur = applySceneOp(cur, op, opts).scene;
      ops.push(op);
    } catch (e) {
      if (!(e instanceof SceneOpError)) throw e;
      skipped.push(m);
    }
  }
  return { ops, skipped };
}
