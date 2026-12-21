/**
 * Voxels (T307), LiMixer initial values (decision 0008): capacity 8192, spawn rate
 * 20000 x Throttle^2 per second at random capture samples (human only, confidence >= medium),
 * lifetime 0..0.4 s (random^12: mostly very short), cubes of 0.01 m that shrink over life,
 * positions snapped to a 0.01 m grid (at spawn and at draw), up force (0, 0.1, 0) m/s^2,
 * drag 3, turbulence strength 4 / frequency 10 / 6 octaves. Opaque lit cubes (OutputMesh).
 *
 * Default off (Throttle 0, asleep) like every lane.
 */
import { curveParams, type CurveKey } from '../curve';
import { LANE_EFFECT_DEFAULTS, VOXELS_UPDATE } from '@render-riff/features';
import type { EffectDef } from '../schema';

/** Size over normalised life: full size, easing down, vanishing at the end. */
export const VOXELS_SIZE_CURVE: readonly CurveKey[] = [
  { t: 0, v: 1 },
  { t: 0.6, v: 0.8 },
  { t: 1, v: 0 },
];

export const VOXELS: EffectDef = {
  schema: 'render-riff.vfx-effect',
  version: 2,
  id: 'voxels',
  name: LANE_EFFECT_DEFAULTS.voxels.name,
  capacity: 8192,
  emitter: [{ id: 'spawnRate', module: 'SpawnRate', params: { trigger: 'rate', rate: 20_000 } }],
  initialize: [
    {
      id: 'spawn',
      module: 'PositionFromDepth',
      params: {
        sampling: 'random',
        minConfidence: 1,
        includeHuman: true,
        includeNonHuman: false,
      },
    },
    { id: 'life', module: 'SetLifetimePow', params: { min: 0, max: 0.4, power: 12 } },
    { id: 'snap', module: 'SnapToGrid', params: { cell: 0.01 } },
    { id: 'color', module: 'SetColorFromCapture', params: { gain: 1, alpha: 1 } },
  ],
  update: [
    { id: 'drag', module: 'Drag', params: { coefficient: 3 } },
    {
      id: 'turb',
      module: 'Turbulence',
      params: { strength: 4, frequency: 10, speed: 0.5, octaves: 6 },
    },
    {
      id: 'size',
      module: 'SizeOverLife',
      params: { size: 0.01, ...curveParams(VOXELS_SIZE_CURVE) },
    },
    { id: 'age', module: 'AgeAndKill' },
  ],
  render: [
    { id: 'out', module: 'OutputMesh', params: { mesh: 'cube', sizeScale: 1, snapCell: 0.01 } },
  ],
  userUpdate: { source: VOXELS_UPDATE },
};
