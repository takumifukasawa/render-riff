/**
 * SC01 (decision 0022 D, use case 3): the iPhone plugin module `render-riff/iphone`. It replaces
 * the hand-written capture driving of the output's `scene-cameras.ts`:
 *
 * - **Input**: the app feeds the phone through an `IphoneInput` (`setIphoneSource`: a function
 *   returning the capture pose and the tracking state). The module's system samples it once per
 *   frame (`update` / `before`, ahead of every entity hook), so every script of a frame sees the
 *   same pose. No source = disconnected, no pose.
 * - **IphoneCamera** (component type `iphoneCamera`, the iPhone Camera's primary component): in
 *   `update` it writes the entity's local `transform.t` / `transform.r` from the capture pose
 *   (parent folded out, scale kept) into the override patch, like Orbit / Follow (SA06). The
 *   renderers read the effective scene, so the Game view, the Scene view (one pose, no ghost:
 *   decision 0023) and a Follow of the iPhone Camera (`ctx.worldMatrix`) all see the capture
 *   pose. No pose yet: it writes nothing (the authored pose). A disabled one keeps its last pose
 *   (0022 B). It has no props (its `blendIn` is read by the cameras from the stored data).
 * - **Exports** (what `import { getPose } from 'render-riff/iphone'` gives): `getPose()` = this
 *   frame's capture pose in the scene's conventions (world space, right-handed, +Y up, the camera
 *   looking down -Z; `rotation` in Euler degrees YXZ as `transform.r`, decision 0024 B) or null
 *   before a pose arrived; the last pose stays while the state is `lost`. `getTrackingState()` =
 *   `disconnected` (no phone link and no clip playing), `connected` (linked, no pose yet),
 *   `tracking` (a fresh pose: a frame within the staleness window, or a paused clip holding its
 *   frame), `lost` (a pose arrived before but no fresh frame now). `IphoneCamera` (for
 *   `ctx.getComponent`).
 * - **Disabled module** (module registry enabled state; decision 0022 D): the runner does not run
 *   `IphoneCamera` (the iPhone Camera stays at its authored pose and the cameras treat it as not
 *   usable), the app writes no `render-riff/iphone.d.ts` and importing it is a Play diagnostic.
 *
 * Scripts run in Play only, so in Edit nothing samples and nothing drives. Plain data + functions;
 * the module itself (`iphoneModule`) is assembled in `modules.ts` with the other built-ins.
 */
import { IPHONE_CAMERA_ACTOR } from './cameras';
import { rotationFromQuat } from './math';
import { decomposeRigid } from './pose';
import type { SystemDef } from './modules';
import { defineComponent, type ComponentDefinition } from './script';
import type { EulerDeg, Quat, Vec3 } from './types';
import { writeWorldPose } from './world-pose';

export const IPHONE_MODULE = 'render-riff/iphone';
/**
 * F5-7: the iPhone remote-control plugin (docs/plans/active/f5-iphone-control.md). It rides on
 * the iPhone link, so it depends on `render-riff/iphone` (off with it). It has no script API in
 * v1: the module only gates the app side (the capture utility's `remote-enable`, the output's
 * remote executor, the Remote panel and its header chip). Assembled in modules.ts.
 */
export const REMOTE_MODULE = 'render-riff/remote';

export type IphoneTrackingState = 'disconnected' | 'connected' | 'tracking' | 'lost';

/** What the app gives the module each frame (`setIphoneSource`). */
export type IphoneFeed = {
  /** Camera-to-world, column-major 16 numbers, scene conventions; null = no pose yet. */
  pose: ArrayLike<number> | null;
  state: IphoneTrackingState;
};

/** The capture pose as a script reads it (frozen). */
export type IphonePose = {
  readonly position: Readonly<Vec3>;
  /** Euler degrees, order YXZ (as `transform.r`). */
  readonly rotation: Readonly<EulerDeg>;
  readonly quaternion: Readonly<Quat>;
  /** Camera-to-world, column-major 16 numbers. */
  readonly matrix: readonly number[];
};

export type IphoneInput = {
  source: (() => IphoneFeed) | null;
  /** This frame's sample (taken by the module's system). */
  pose: IphonePose | null;
  state: IphoneTrackingState;
};

export function createIphoneInput(): IphoneInput {
  return { source: null, pose: null, state: 'disconnected' };
}

/** The app-wide input the built-in `render-riff/iphone` reads (the output window feeds it). */
export const iphoneInput: IphoneInput = createIphoneInput();

/** Sets (null: clears) where the module reads the phone from. */
export function setIphoneSource(i: IphoneInput, source: (() => IphoneFeed) | null): void {
  i.source = source;
  if (!source) {
    i.pose = null;
    i.state = 'disconnected';
  }
}

function poseOf(m: ArrayLike<number>): IphonePose | null {
  if (m.length !== 16) return null;
  const matrix = Array.from(m);
  if (!matrix.every(Number.isFinite)) return null;
  const d = decomposeRigid(matrix);
  return Object.freeze({
    position: Object.freeze([d.position[0], d.position[1], d.position[2]] as Vec3),
    rotation: Object.freeze(rotationFromQuat(d.rotation)),
    quaternion: Object.freeze([...d.rotation] as Quat),
    matrix: Object.freeze(matrix),
  });
}

/** Takes this frame's sample from the source (the module's system calls it once per frame). */
export function sampleIphoneInput(i: IphoneInput): void {
  const f = i.source?.() ?? null;
  if (!f) {
    i.pose = null;
    i.state = 'disconnected';
    return;
  }
  i.pose = f.pose ? poseOf(f.pose) : null;
  i.state = f.state;
}

/**
 * The tracking state from what the output knows: a pose sampled now (`hasPose`), a frame within
 * the staleness window or a held clip frame (`fresh`), a phone link or a clip playing (`linked`).
 */
export function iphoneTrackingState(o: {
  hasPose: boolean;
  fresh: boolean;
  linked: boolean;
}): IphoneTrackingState {
  if (o.hasPose) return o.fresh ? 'tracking' : 'lost';
  return o.linked ? 'connected' : 'disconnected';
}

/** The iPhone Camera's component definition (no props). */
export type IphoneCameraDefinition = ComponentDefinition<Record<never, never>>;

/** What `render-riff/iphone` exports to scripts. */
export type IphoneExports = {
  readonly IphoneCamera: IphoneCameraDefinition;
  readonly getPose: () => IphonePose | null;
  readonly getTrackingState: () => IphoneTrackingState;
};

/** The `IphoneCamera` component of the module reading `i`. */
export function createIphoneCamera(i: IphoneInput): IphoneCameraDefinition {
  return defineComponent({
    id: IPHONE_CAMERA_ACTOR,
    update(self, ctx) {
      const p = i.pose;
      if (p) writeWorldPose(ctx, self.entity, p.matrix);
    },
  });
}

/** The module's parts for `i` (assembled by `defineModule` in modules.ts). */
export function iphoneModuleParts(i: IphoneInput): {
  components: IphoneCameraDefinition[];
  systems: SystemDef[];
  exports: IphoneExports;
} {
  const IphoneCamera = createIphoneCamera(i);
  return {
    components: [IphoneCamera],
    systems: [{ stage: 'update', order: 'before', run: () => sampleIphoneInput(i) }],
    exports: {
      IphoneCamera,
      getPose: (): IphonePose | null => i.pose,
      getTrackingState: (): IphoneTrackingState => i.state,
    },
  };
}
