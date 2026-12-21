/**
 * PointCloud (M1), LiMixer initial values (decision 0008): capacity 98304, a grid burst of
 * ~320x240 samples per depth refresh, quad size 0.004 m, confidence >= medium, human only.
 * Lifetime is a little over one capture interval so the cloud is refreshed, not accumulated.
 */
import { LANE_EFFECT_DEFAULTS, POINT_CLOUD_UPDATE } from '@render-riff/features';
import type { EffectDef } from '../schema';

export const POINT_CLOUD: EffectDef = {
  schema: 'render-riff.vfx-effect',
  version: 2,
  id: 'pointcloud',
  name: LANE_EFFECT_DEFAULTS.pointcloud.name,
  capacity: 98_304,
  emitter: [{ id: 'spawnRate', module: 'SpawnRate', params: { trigger: 'captureBurst' } }],
  initialize: [
    {
      id: 'spawn',
      module: 'PositionFromDepth',
      params: {
        sampling: 'grid',
        gridCols: 320,
        gridRows: 240,
        minConfidence: 1,
        includeHuman: true,
        includeNonHuman: false,
      },
    },
    { id: 'life', module: 'SetLifetime', params: { min: 0.045, max: 0.06 } },
    { id: 'size', module: 'SetSize', params: { size: 0.004 } },
    { id: 'color', module: 'SetColorFromCapture', params: { gain: 1, alpha: 1 } },
  ],
  update: [{ id: 'age', module: 'AgeAndKill' }],
  render: [{ id: 'out', module: 'OutputQuad', params: { blend: 'alpha', sizeScale: 1 } }],
  userUpdate: { source: POINT_CLOUD_UPDATE },
};
