/**
 * Deferred lighting controls (T414), namespace `lighting`: MIDI targets / the registry address
 * them as `lighting.ambient` etc. Read every frame by the stage-3 view's lighting pass.
 */
import { createParamSet, defineParams, getParam, type ParamSet } from '@render-riff/params';
import type { LightingSettings } from '@render-riff/render-graph/standard';

export const LIGHTING_PARAMS = defineParams('lighting', [
  {
    id: 'enabled',
    label: 'deferred lighting',
    group: 'lighting',
    type: 'bool',
    default: true,
    description: 'Light the G-buffer (off: lit surfaces show only their emissive).',
  },
  {
    id: 'direct',
    label: 'lights',
    group: 'lighting',
    type: 'float',
    default: 1,
    min: 0,
    max: 4,
    midi: true,
    description: 'Scale of every light entity (directional / point).',
  },
  {
    id: 'ambient',
    label: 'ambient',
    group: 'lighting',
    type: 'float',
    default: 1,
    min: 0,
    max: 4,
    midi: true,
    description: 'Scale of the ambient term (cube-mip sky IBL).',
  },
]);

export type LightingParamSet = ParamSet<typeof LIGHTING_PARAMS.params>;

export function createLightingParams(): LightingParamSet {
  return createParamSet(LIGHTING_PARAMS);
}

export function lightingSettings(p: LightingParamSet, out: LightingSettings): LightingSettings {
  out.enabled = getParam(p, 'enabled');
  out.direct = getParam(p, 'direct');
  out.ambient = getParam(p, 'ambient');
  return out;
}
