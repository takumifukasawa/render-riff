/**
 * X1-5 (decision 0030 §2): the camera rig's output fit and default-Orbit params (registry
 * namespace `camera`, MIDI-bindable): how the 4:3 capture image sits in the 16:9 output, the
 * orientation mode, and the default Orbit's yaw / pitch / distance. The rig binding
 * (`bindCameraParams`) lives in the renderer (`stage3/camera/camera-params.ts`).
 */
import { defineParams } from '@render-riff/params';
import { DEFAULT_ORBIT } from '@render-riff/scene';

/** How the capture image fits the output: crop (fill) or letterbox (whole image, bars). */
export const CAMERA_FIT_MODES = ['crop', 'letterbox'] as const;
export type CameraFitMode = (typeof CAMERA_FIT_MODES)[number];

/**
 * `camera.orientationMode` (T316): `landscape` (only landscapeLeft / landscapeRight), `lock`
 * (freeze the current value) or `auto4` (all four from the pose).
 */
export const ORIENTATION_MODES = ['landscape', 'lock', 'auto4'] as const;
export type OrientationMode = (typeof ORIENTATION_MODES)[number];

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
  {
    id: 'orbitYaw',
    label: 'orbit yaw',
    group: 'camera',
    type: 'float',
    default: DEFAULT_ORBIT.yaw,
    min: -180,
    max: 180,
    midi: true,
    description:
      'Default Orbit (Main Camera): degrees around +Y (0 = on the target +Z side). Mouse drag in the Game view.',
  },
  {
    id: 'orbitPitch',
    label: 'orbit pitch',
    group: 'camera',
    type: 'float',
    default: DEFAULT_ORBIT.pitch,
    min: -85,
    max: 85,
    midi: true,
    description:
      'Default Orbit (Main Camera): degrees above the target. Mouse drag in the Game view.',
  },
  {
    id: 'orbitDistance',
    label: 'orbit distance',
    group: 'camera',
    type: 'float',
    default: DEFAULT_ORBIT.distance,
    min: 0.2,
    max: 50,
    midi: true,
    description: 'Default Orbit (Main Camera): metres from the target. Wheel in the Game view.',
  },
]);
