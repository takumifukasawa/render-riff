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
 * `bindCameraParams(rig, orientation)` applies changes to the rig (the rig reads the fit every
 * frame) and to the orientation target (the view's resolver) live.
 */
import {
  defineParams,
  ParamSet,
  type ParamValues,
  createParamSet,
  subscribeParams,
} from '@render-riff/params';
import type { CameraRig } from '../camera/camera-rig';
import type { FitMode } from '../camera/projection';
import { ORIENTATION_MODES, type OrientationMode } from './pose-orientation';

/** What `camera.orientationMode` drives (the stage-3 view). */
export interface OrientationModeTarget {
  orientationMode: OrientationMode;
}

export const CAMERA_FIT_MODES = ['crop', 'letterbox'] as const satisfies readonly FitMode[];

export const CAMERA_PARAMS = defineParams('camera', [
  {
    id: 'fitMode',
    label: 'fit',
    group: 'camera',
    type: 'enum',
    default: 'crop',
    options: CAMERA_FIT_MODES,
    midi: true,
    description: 'crop = fill the 16:9 output (cut top / bottom); letterbox = whole image, bars.',
  },
  {
    id: 'cropOffset',
    label: 'crop offset',
    group: 'camera',
    type: 'float',
    default: 0,
    min: -1,
    max: 1,
    midi: true,
    description:
      'Which part a crop keeps along the cropped axis (+ = top). No effect in letterbox.',
  },
  {
    id: 'orientationMode',
    label: 'orientation',
    group: 'camera',
    type: 'enum',
    default: 'landscape',
    options: ORIENTATION_MODES,
    midi: true,
    description:
      'landscape = follow the pose between landscapeLeft / landscapeRight only; lock = freeze the current value; auto4 = all four orientations from the pose.',
  },
]);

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
    ...(orientation ? { orientationMode: orientation.orientationMode } : {}),
  });
  const off = subscribeParams(params, ({ id, value }) => {
    if (id === 'fitMode') rig.fitMode = value as FitMode;
    else if (id === 'cropOffset') rig.cropOffset = value as number;
    else if (id === 'orientationMode' && orientation)
      orientation.orientationMode = value as OrientationMode;
  });
  return { params, dispose: off };
}
