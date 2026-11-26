/**
 * The camera rig's output fit as params (registry namespace `camera`, MIDI-bindable): how the
 * 4:3 capture image sits in the 16:9 output.
 *
 * - `camera.fitMode`: `crop` (fill, the default; cuts the top / bottom) or `letterbox` (whole
 *   image, black bars). As a MIDI target the knob picks the half it is in.
 * - `camera.cropOffset`: which part is kept when cropping, -1..1 (+ = top).
 *
 * `bindCameraParams(rig)` applies changes to the rig live (the rig reads both every frame).
 */
import { defineParams, ParamSet, type ParamValues } from '@render-riff/params';
import type { CameraRig } from '../camera/camera-rig';
import type { FitMode } from '../camera/projection';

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
]);

export type CameraParams = ParamValues<typeof CAMERA_PARAMS.params>;
export type CameraParamSet = ParamSet<typeof CAMERA_PARAMS.params>;

/** Params initialised from the rig's current fit; later changes are applied to the rig. */
export function bindCameraParams(rig: CameraRig): { params: CameraParamSet; dispose(): void } {
  const params = new ParamSet(CAMERA_PARAMS, {
    fitMode: rig.fitMode,
    cropOffset: rig.cropOffset,
  });
  const off = params.subscribe(({ id, value }) => {
    if (id === 'fitMode') rig.fitMode = value as FitMode;
    else if (id === 'cropOffset') rig.cropOffset = value as number;
  });
  return { params, dispose: off };
}
