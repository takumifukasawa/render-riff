/**
 * Field avoid demo (T308; dev flag VITE_VFX_POINTCLOUDAVOID_ON=1, field side VITE_FIELD_DEMO=1): a PointCloud-derived lane whose
 * points start on the background (non-human depth), accelerate toward the phone (+Z, the fake
 * sender's camera looks down -Z) and are pushed down the density gradient by `AvoidDensity`.
 * With the field splatting only people, the points swerve around the person (the fake sender's
 * moving cube) and leave a hole behind it. `SplatDensity` (weight 0 = off, live param
 * `vfx.pointcloudAvoid.splat.weight`) lets the points feed the field too.
 */
import type { EffectDef } from '../schema';
import { POINT_CLOUD } from './point-cloud';

export const FIELD_AVOID_UPDATE = `// Avoid demo: fly toward the phone (+Z); AvoidDensity pushes around dense cells.
vec3 update(vec3 position, vec3 velocity, float age, float lifetime, float time) {
    return vec3(0.0, 0.0, 3.0);
}
`;

export const POINT_CLOUD_AVOID: EffectDef = {
  ...POINT_CLOUD,
  id: 'pointcloudAvoid',
  name: 'Point cloud (field avoid demo)',
  capacity: 98_304,
  nodes: [
    {
      id: 'spawn',
      block: 'SpawnFromDepth',
      params: {
        sampling: 'random',
        trigger: 'rate',
        rate: 60_000,
        minConfidence: 1,
        includeHuman: false,
        includeNonHuman: true,
      },
    },
    { id: 'life', block: 'SetLifetime', params: { min: 1.2, max: 1.6 } },
    { id: 'size', block: 'SetSize', params: { size: 0.012 } },
    { id: 'color', block: 'SetColorFromCapture', params: { gain: 1.6, alpha: 1 } },
    { id: 'avoid', block: 'AvoidDensity', params: { strength: 4, maxAccel: 60 } },
    { id: 'drag', block: 'Drag', params: { coefficient: 0.6 } },
    { id: 'splat', block: 'SplatDensity', params: { weight: 0 } },
    { id: 'age', block: 'AgeAndKill' },
    { id: 'out', block: 'OutputQuad', params: { blend: 'additive', sizeScale: 1 } },
  ],
  edges: [{ from: { node: 'spawn', port: 'uv' }, to: { node: 'color', port: 'uv' } }],
  update: { source: FIELD_AVOID_UPDATE },
};
