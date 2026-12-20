/**
 * SDF object declarations (catalogue feature `sdf`; X1-4, decision 0030 §2): the settings the
 * SDF pass reads every frame, its defaults and the param declarations (namespace `sdf`:
 * `sdf.enabled`, ... in the registry / MIDI targets, rows of the inspector's SDF section). The
 * WebGPU pass is render-graph `standard/sdf.ts`; the app's param set is
 * `stage3/scene/sdf-params.ts`.
 */
import { defineParams } from '@render-riff/params';

/** The template's march loop bound (`maxSteps` is clamped to it). */
export const SDF_MAX_STEPS = 512;

export interface SdfSettings {
  enabled: boolean;
  /** Sphere-tracing steps per pixel (1..SDF_MAX_STEPS). */
  maxSteps: number;
  /** Hit threshold: map(p) below this (object units) is a hit. */
  epsilon: number;
  /** Clip the march to the real depth already in the view (off: march the whole box). */
  earlyOut: boolean;
  /** Central-difference step of the normal (object units). */
  normalEpsilon: number;
  /** SDF objects cast into the directional shadow map. */
  castShadows: boolean;
}

export const DEFAULT_SDF: SdfSettings = {
  enabled: true,
  maxSteps: 96,
  epsilon: 0.0005,
  earlyOut: true,
  normalEpsilon: 0.001,
  castShadows: true,
};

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
