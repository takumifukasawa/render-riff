/**
 * SV1: the ops that turn one scene into another, for taking a file over as ONE undo step. The same
 * entities in the same places: only their changed fields (nothing that runs on the others
 * restarts); else everything is replaced. Pure.
 */
import type { Entity, Scene, SceneOp } from '@render-riff/scene';

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const fieldOps = (from: Entity, to: Entity): SceneOp[] => {
  const a = from as unknown as Record<string, unknown>;
  const b = to as unknown as Record<string, unknown>;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((k) => !same(a[k], b[k]))
    .map((k): SceneOp => ({
      op: 'set',
      id: from.id,
      path: [k],
      ...(b[k] === undefined ? {} : { value: b[k] }),
    }));
};

export function sceneReplaceOps(from: Scene, to: Scene): SceneOp[] {
  const a = from.entities;
  const b = to.entities;
  if (a.length === b.length && a.every((e, i) => e.id === b[i]!.id && e.parent === b[i]!.parent))
    return a.flatMap((e, i) => fieldOps(e, b[i]!));
  return [
    ...a.filter((e) => e.parent === null).map((e): SceneOp => ({ op: 'remove', id: e.id })),
    ...(b.length > 0 ? [{ op: 'add', entities: [...b] } as SceneOp] : []),
  ];
}
