/**
 * Deferred lighting controls (T414), namespace `lighting`: MIDI targets / the registry address
 * them as `lighting.ambient` etc. Read every frame by the stage-3 view's lighting pass.
 */
import { createParamSet, getParam, type ParamSet } from '@render-riff/params';
import { LIGHTING_PARAMS, type LightingSettings } from '@render-riff/features';

/** The declarations live in the catalogue (`packages/features`, X1-4). */
export { LIGHTING_PARAMS };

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
