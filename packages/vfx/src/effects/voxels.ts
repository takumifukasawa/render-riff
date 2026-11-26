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
import type { EffectDef } from '../schema';

export const VOXELS_UPDATE = `// Voxels update: return an acceleration (m/s^2) for one particle.
// Visible: time, deltaTime, throttle, midi[16], particleIndex, particleSeed, particleColor.
vec3 update(vec3 position, vec3 velocity, float age, float lifetime, float time) {
    return vec3(0.0, 0.1, 0.0);
}
`;

/** Size over normalised life: full size, easing down, vanishing at the end. */
export const VOXELS_SIZE_CURVE: readonly CurveKey[] = [
  { t: 0, v: 1 },
  { t: 0.6, v: 0.8 },
  { t: 1, v: 0 },
];

export const VOXELS: EffectDef = {
  schema: 'render-riff.vfx-effect',
  version: 1,
  id: 'voxels',
  name: 'Voxels',
  capacity: 8192,
  nodes: [
    {
      id: 'spawn',
      block: 'SpawnFromDepth',
      params: {
        sampling: 'random',
        trigger: 'rate',
        rate: 20_000,
        minConfidence: 1,
        includeHuman: true,
        includeNonHuman: false,
      },
    },
    { id: 'life', block: 'SetLifetimePow', params: { min: 0, max: 0.4, power: 12 } },
    { id: 'snap', block: 'SnapToGrid', params: { cell: 0.01 } },
    { id: 'color', block: 'SetColorFromCapture', params: { gain: 1, alpha: 1 } },
    { id: 'drag', block: 'Drag', params: { coefficient: 3 } },
    {
      id: 'turb',
      block: 'Turbulence',
      params: { strength: 4, frequency: 10, speed: 0.5, octaves: 6 },
    },
    {
      id: 'size',
      block: 'SizeOverLife',
      params: { size: 0.01, ...curveParams(VOXELS_SIZE_CURVE) },
    },
    { id: 'age', block: 'AgeAndKill' },
    { id: 'out', block: 'OutputMesh', params: { mesh: 'cube', sizeScale: 1, snapCell: 0.01 } },
  ],
  edges: [{ from: { node: 'spawn', port: 'uv' }, to: { node: 'color', port: 'uv' } }],
  update: { source: VOXELS_UPDATE },
};
