/**
 * SA06 / SC01: writing a world pose into an entity through its script view (the override patch):
 * the parent is folded out, so the entity's local `t` / `r` place it at `world`; its scale is
 * kept. Shared by the camera movers of the core module (Orbit / Follow) and the iPhone module's
 * iPhone Camera.
 */
import { rotationFromQuat } from './math';
import { decomposeRigid, invertAffine, multiplyPose } from './pose';
import type { EntityView, ScriptContext } from './script';

/** Writes the world pose `world` as the entity's local `t` / `r` (parent folded out). */
export function writeWorldPose(
  ctx: ScriptContext,
  entity: EntityView,
  world: ArrayLike<number>,
): void {
  let m: ArrayLike<number> = world;
  if (entity.parent !== null) {
    const parent = ctx.worldMatrix(entity.parent);
    if (parent) m = multiplyPose(invertAffine(parent), world);
  }
  const d = decomposeRigid(m);
  entity.transform.t = [d.position[0], d.position[1], d.position[2]];
  // V605 (decision 0024 B): the principal triple each frame (no `near`): a Play-time value going
  // from 179 to -179 is accepted (it is not saved)
  entity.transform.r = rotationFromQuat(d.rotation);
}
