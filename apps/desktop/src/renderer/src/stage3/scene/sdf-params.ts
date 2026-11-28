/**
 * SDF object controls (T416), namespace `sdf`: `sdf.enabled` etc. in the registry / MIDI
 * targets, rows of the inspector's SDF section (generated from these declarations). Read every
 * frame by the stage-3 view's SDF pass (render-graph `standard/sdf.ts`).
 */
import { createParamSet, defineParams, getParam, type ParamSet } from '@render-riff/params';
import { DEFAULT_SDF, SDF_MAX_STEPS, type SdfSettings } from '@render-riff/render-graph/standard';

export const SDF_PARAMS = defineParams('sdf', [
  {
    id: 'enabled',
    label: 'SDF objects',
    group: 'sdf',
    type: 'bool',
    default: DEFAULT_SDF.enabled,
    description: 'Draw the scene’s SDF objects (raymarched in their proxy boxes).',
  },
  {
    id: 'maxSteps',
    label: 'max steps',
    group: 'sdf',
    type: 'int',
    default: DEFAULT_SDF.maxSteps,
    min: 1,
    max: SDF_MAX_STEPS,
    description: 'Sphere-tracing steps per pixel (more: thin features and grazing rays hit).',
  },
  {
    id: 'epsilon',
    label: 'hit epsilon',
    group: 'sdf',
    type: 'float',
    default: DEFAULT_SDF.epsilon,
    min: 0.00001,
    max: 0.05,
    description: 'A step whose distance is below this (object units) is a hit.',
  },
  {
    id: 'normalEpsilon',
    label: 'normal step',
    group: 'sdf',
    type: 'float',
    default: DEFAULT_SDF.normalEpsilon,
    min: 0.00001,
    max: 0.05,
    description: 'Central-difference step of the surface normal (object units).',
  },
  {
    id: 'earlyOut',
    label: 'real-depth early-out',
    group: 'sdf',
    type: 'bool',
    default: DEFAULT_SDF.earlyOut,
    description:
      'Stop the march at the real depth already drawn (capture, meshes): hidden pixels skip the march.',
  },
  {
    id: 'castShadows',
    label: 'cast shadows',
    group: 'sdf',
    type: 'bool',
    default: DEFAULT_SDF.castShadows,
    description: 'SDF objects cast into the directional shadow map.',
  },
]);

export type SdfParamSet = ParamSet<typeof SDF_PARAMS.params>;

export function createSdfParams(): SdfParamSet {
  return createParamSet(SDF_PARAMS);
}

export function sdfSettings(p: SdfParamSet, out: SdfSettings): SdfSettings {
  out.enabled = getParam(p, 'enabled');
  out.maxSteps = getParam(p, 'maxSteps');
  out.epsilon = getParam(p, 'epsilon');
  out.normalEpsilon = getParam(p, 'normalEpsilon');
  out.earlyOut = getParam(p, 'earlyOut');
  out.castShadows = getParam(p, 'castShadows');
  return out;
}
