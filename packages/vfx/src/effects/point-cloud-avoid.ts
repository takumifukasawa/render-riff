/**
 * Field avoid demo (T308; dev flag VITE_VFX_POINTCLOUDAVOID_ON=1, field side VITE_FIELD_DEMO=1): a PointCloud-derived lane whose
 * points start on the background (non-human depth), accelerate toward the phone (+Z, the fake
 * sender's camera looks down -Z) and are pushed down the density gradient by `AvoidDensity`.
 * With the field splatting only people, the points swerve around the person (the fake sender's
 * moving cube) and leave a hole behind it. `SplatDensity` (weight 0 = off, live param
 * `vfx.pointcloudAvoid.splat.weight`) lets the points feed the field too.
 */
import { LANE_EFFECT_DEFAULTS, FIELD_AVOID_UPDATE } from '@render-riff/features';
import type { EffectDef } from '../schema';
import { POINT_CLOUD } from './point-cloud';

export const POINT_CLOUD_AVOID: EffectDef = {
  ...POINT_CLOUD,
  id: 'pointcloudAvoid',
  name: LANE_EFFECT_DEFAULTS.pointcloudAvoid.name,
  capacity: 98_304,
  emitter: [{ id: 'spawnRate', module: 'SpawnRate', params: { trigger: 'rate', rate: 60_000 } }],
  initialize: [
    {
      id: 'spawn',
      module: 'PositionFromDepth',
      params: {
        sampling: 'random',
        minConfidence: 1,
        includeHuman: false,
        includeNonHuman: true,
      },
    },
    { id: 'life', module: 'SetLifetime', params: { min: 1.2, max: 1.6 } },
    { id: 'size', module: 'SetSize', params: { size: 0.012 } },
    { id: 'color', module: 'SetColorFromCapture', params: { gain: 1.6, alpha: 1 } },
  ],
  update: [
    { id: 'avoid', module: 'AvoidDensity', params: { strength: 4, maxAccel: 60 } },
    { id: 'drag', module: 'Drag', params: { coefficient: 0.6 } },
    { id: 'splat', module: 'SplatDensity', params: { weight: 0 } },
    { id: 'age', module: 'AgeAndKill' },
  ],
  render: [{ id: 'out', module: 'OutputQuad', params: { blend: 'additive', sizeScale: 1 } }],
  userUpdate: { source: FIELD_AVOID_UPDATE },
};
