/**
 * The camera rig's output fit as params (registry namespace `camera`, MIDI-bindable): how the
 * 4:3 capture image sits in the 16:9 output.
 *
 * - `camera.fitMode`: `crop` (fill, the default; cuts the top / bottom) or `letterbox` (whole
 *   image, black bars). As a MIDI target the knob picks the half it is in.
 * - `camera.cropOffset`: which part is kept when cropping, -1..1 (+ = top).
 *
 * - `camera.orientationMode` (T316): `landscape` (default; only landscapeLeft / landscapeRight, a
 *   portrait pose keeps the current side), `lock` (freeze the current value) or `auto4` (all four
 *   from the pose). Cycled by the `O` key, the status panel buttons or a MIDI knob.
 *
 * - C401 `camera.orbitYaw` / `camera.orbitPitch` (degrees) / `camera.orbitDistance` (m): the
 *   default Orbit (C402: on the Main Camera; the Orbit Camera preset's too) references them (`{ param }`, packages/scene ORBIT_PARAM_IDS);
 *   MIDI / timeline / palette drive them, and a mouse drag / wheel in the Game view writes them
 *   while that camera is live (stage3-runtime.ts). Read every frame by scene-cameras.ts.
 *
 * `bindCameraParams(rig, orientation)` applies changes to the rig (the rig reads the fit every
 * frame) and to the orientation target (the view's resolver) live.
 */
import { ParamSet, type ParamValues, createParamSet, subscribeParams } from '@render-riff/params';
import { CAMERA_PARAMS } from '@render-riff/features';
import type { CameraRig } from '../camera/camera-rig';
import type { FitMode } from '../camera/projection';
import type { OrientationMode } from './pose-orientation';

/** Declarations + defaults: the catalogue's (`@render-riff/features` camera.ts, X1-5). */
export { CAMERA_FIT_MODES, CAMERA_PARAMS } from '@render-riff/features';

/** What `camera.orientationMode` drives (the stage-3 view). */
export interface OrientationModeTarget {
  get(): OrientationMode;
  set(m: OrientationMode): void;
}

export type CameraParams = ParamValues<typeof CAMERA_PARAMS.params>;
export type CameraParamSet = ParamSet<typeof CAMERA_PARAMS.params>;

/** Params initialised from the rig's current fit; later changes are applied to the rig. */
export function bindCameraParams(
  rig: CameraRig,
  orientation?: OrientationModeTarget,
): { params: CameraParamSet; dispose(): void } {
  const params = createParamSet(CAMERA_PARAMS, {
    fitMode: rig.fitMode,
    cropOffset: rig.cropOffset,
    ...(orientation ? { orientationMode: orientation.get() } : {}),
  });
  const off = subscribeParams(params, ({ id, value }) => {
    if (id === 'fitMode') rig.fitMode = value as FitMode;
    else if (id === 'cropOffset') rig.cropOffset = value as number;
    else if (id === 'orientationMode' && orientation) orientation.set(value as OrientationMode);
  });
  return { params, dispose: off };
}
