/**
 * Directional shadow controls (T415), namespace `shadow`: `shadow.enabled` etc. in the registry /
 * MIDI targets, rows of the inspector's Shadow section (generated from these declarations). Read
 * every frame by the stage-3 view's shadow provider (render-graph `standard/shadow.ts`).
 */
import { createParamSet, defineParams, getParam, type ParamSet } from '@render-riff/params';
import {
  DEFAULT_SHADOW,
  MAX_PCF_RADIUS,
  SHADOW_RESOLUTIONS,
  type ShadowResolution,
  type ShadowSettings,
} from '@render-riff/render-graph/standard';

export const SHADOW_PARAMS = defineParams('shadow', [
  {
    id: 'enabled',
    label: 'shadows',
    group: 'shadow',
    type: 'bool',
    default: DEFAULT_SHADOW.enabled,
    description:
      'Directional shadow map of the first directional light with Cast shadows (off: no map is drawn).',
  },
  {
    id: 'resolution',
    label: 'map size',
    group: 'shadow',
    type: 'enum',
    default: DEFAULT_SHADOW.resolution,
    options: SHADOW_RESOLUTIONS,
    liveSafe: false,
    description: 'Shadow map texels per side (the map is re-created on change).',
  },
  {
    id: 'bias',
    label: 'depth bias',
    group: 'shadow',
    type: 'float',
    default: DEFAULT_SHADOW.bias,
    min: 0,
    max: 8,
    unit: 'texels',
    description: 'Constant depth bias against acne, in shadow texels.',
  },
  {
    id: 'normalBias',
    label: 'normal bias',
    group: 'shadow',
    type: 'float',
    default: DEFAULT_SHADOW.normalBias,
    min: 0,
    max: 8,
    unit: 'texels',
    description: 'Receiver offset along its normal, in shadow texels.',
  },
  {
    id: 'pcfRadius',
    label: 'PCF radius',
    group: 'shadow',
    type: 'int',
    default: DEFAULT_SHADOW.pcfRadius,
    min: 0,
    max: MAX_PCF_RADIUS,
    unit: 'texels',
    description: 'Soft edge: (2 r + 1)^2 filtered compare taps (0 = one 2x2 compare).',
  },
  {
    id: 'distance',
    label: 'distance',
    group: 'shadow',
    type: 'float',
    default: DEFAULT_SHADOW.distance,
    min: 1,
    max: 200,
    unit: 'm',
    description:
      'Shadowed range from the game camera (the map covers this frustum slice, or the scene meshes when smaller).',
  },
]);

export type ShadowParamSet = ParamSet<typeof SHADOW_PARAMS.params>;

export function createShadowParams(): ShadowParamSet {
  return createParamSet(SHADOW_PARAMS);
}

export function shadowSettings(p: ShadowParamSet, out: ShadowSettings): ShadowSettings {
  out.enabled = getParam(p, 'enabled');
  out.resolution = getParam(p, 'resolution') as ShadowResolution;
  out.bias = getParam(p, 'bias');
  out.normalBias = getParam(p, 'normalBias');
  out.pcfRadius = getParam(p, 'pcfRadius');
  out.distance = getParam(p, 'distance');
  return out;
}
