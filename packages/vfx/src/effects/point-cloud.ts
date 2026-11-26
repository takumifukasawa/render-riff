/**
 * PointCloud (M1), LiMixer initial values (decision 0008): capacity 98304, a grid burst of
 * ~320x240 samples per depth refresh, quad size 0.004 m, confidence >= medium, human only.
 * Lifetime is a little over one capture interval so the cloud is refreshed, not accumulated.
 */
import type { EffectDef } from '../schema';

export const POINT_CLOUD_UPDATE = `// PointCloud update: return an acceleration (m/s^2) for one particle.
// Visible: time, deltaTime, throttle, midi[16], particleIndex, particleSeed, particleColor.
vec3 update(vec3 position, vec3 velocity, float age, float lifetime, float time) {
    return vec3(0.0);
}
`;

export const POINT_CLOUD: EffectDef = {
  schema: 'render-riff.vfx-effect',
  version: 1,
  id: 'pointcloud',
  name: 'Point cloud',
  capacity: 98_304,
  nodes: [
    {
      id: 'spawn',
      block: 'SpawnFromDepth',
      params: {
        sampling: 'grid',
        trigger: 'captureBurst',
        gridCols: 320,
        gridRows: 240,
        minConfidence: 1,
        includeHuman: true,
        includeNonHuman: false,
      },
    },
    { id: 'life', block: 'SetLifetime', params: { min: 0.045, max: 0.06 } },
    { id: 'size', block: 'SetSize', params: { size: 0.004 } },
    { id: 'color', block: 'SetColorFromCapture', params: { gain: 1, alpha: 1 } },
    { id: 'age', block: 'AgeAndKill' },
    { id: 'out', block: 'OutputQuad', params: { blend: 'alpha', sizeScale: 1 } },
  ],
  edges: [{ from: { node: 'spawn', port: 'uv' }, to: { node: 'color', port: 'uv' } }],
  update: { source: POINT_CLOUD_UPDATE },
};
