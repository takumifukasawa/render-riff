/**
 * Stage-3 view of the shared pass interface (@render-riff/gpu-pass): the same `Pass`,
 * `PassRegistry` and `FrameContext`, specialised to the app's CPU camera (`CameraFrame`).
 * Packages (e.g. @render-riff/vfx) implement the generic `Pass<PassCamera>`, which is assignable
 * here. Contract and frame protocol: packages/gpu-pass/src/pass.ts, docs/architecture.md
 * "Stage-3 passes".
 */
import {
  PassRegistry as GenericPassRegistry,
  type FrameContext as GenericFrameContext,
  type Pass as GenericPass,
} from '@render-riff/gpu-pass';
import type { CameraFrame } from '../camera/camera-rig';

export {
  beginLoadPass,
  clearTargets,
  PASS_SLOTS,
  type CaptureTextures,
  type FrameTargets,
  type PassSlot,
} from '@render-riff/gpu-pass';

export type FrameContext = GenericFrameContext<CameraFrame>;
export type Pass = GenericPass<CameraFrame>;
export class PassRegistry extends GenericPassRegistry<CameraFrame> {}
