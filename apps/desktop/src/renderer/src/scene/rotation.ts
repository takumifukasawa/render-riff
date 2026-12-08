/**
 * Euler degrees <-> quaternion for the renderer. V605 (decision 0024 B, scene version 7): the
 * scene stores `transform.r` as Euler degrees, order YXZ (R = Ry * Rx * Rz), and the one
 * conversion pair lives in `@render-riff/scene` (`rotation.ts`); this module re-exports it so the
 * inspector and its tests use the same order as the stored value. (Before V605: order XYZ.)
 * V606 removes the Euler hint and its users of this module.
 */
export { eulerDegToQuat, quatToEulerDeg } from '@render-riff/scene';
