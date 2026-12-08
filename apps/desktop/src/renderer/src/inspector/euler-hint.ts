/**
 * The inspector's Euler display hint (SC06, decision 0014 addendum): the stored rotation is a
 * quaternion, and turning it back into XYZ Euler degrees is not unique (near |y| = 90 the X / Z
 * split jumps; 180 / -180 and equivalent triples). So the inspector remembers, per entity, the
 * Euler degrees last typed or dragged and shows them while they still give the stored quaternion
 * (within `HINT_TOLERANCE`); otherwise the hint is dropped and the degrees are recomputed from the
 * quaternion. An undo / redo or an external change that alters the rotation therefore drops the
 * hint; one that leaves the rotation alone keeps it.
 *
 * In memory only (one per editor page): not saved, not in the scene. Plain data + functions.
 * V605: the conversion is the scene's YXZ pair (lock at |x| = 90) and the stored value is
 * degrees (read through `rotationQuat`); decision 0024 B removes this hint in V606.
 */
import type { Quat, Vec3 } from '@render-riff/scene';
import { eulerDegToQuat, quatToEulerDeg } from '../scene/rotation';

/** Largest 1 - |q1 . q2| (unit quaternions) still counted as the same rotation (~0.0016 deg). */
export const HINT_TOLERANCE = 1e-10;

export type EulerHints = Map<string, Vec3>;

export function createEulerHints(): EulerHints {
  return new Map();
}

const unit = (q: readonly number[]): number[] => {
  const n = Math.hypot(q[0]!, q[1]!, q[2]!, q[3]!) || 1;
  return [q[0]! / n, q[1]! / n, q[2]! / n, q[3]! / n];
};

/** Whether `a` and `b` are the same rotation (q and -q are). */
export function sameRotation(a: readonly number[], b: readonly number[]): boolean {
  const [p, q] = [unit(a), unit(b)];
  const dot = p[0]! * q[0]! + p[1]! * q[1]! + p[2]! * q[2]! + p[3]! * q[3]!;
  return 1 - Math.abs(dot) <= HINT_TOLERANCE;
}

/** Remember `euler` (degrees) as entity `id`'s typed / dragged rotation. */
export function setEulerHint(h: EulerHints, id: string, euler: readonly number[]): void {
  h.set(id, [euler[0]!, euler[1]!, euler[2]!]);
}

/**
 * The Euler degrees to show for entity `id` whose stored rotation is `q`: the hint while it still
 * gives `q`, else (dropping the hint) the degrees computed from `q`.
 */
export function shownEuler(h: EulerHints, id: string, q: Quat | readonly number[]): Vec3 {
  const hint = h.get(id);
  if (hint && sameRotation(eulerDegToQuat(hint), q)) return hint;
  if (hint) h.delete(id);
  return quatToEulerDeg(q);
}

let appHints: EulerHints | null = null;

/** The editor page's hints. */
export function getEulerHints(): EulerHints {
  appHints ??= createEulerHints();
  return appHints;
}
