/**
 * Directional shadow controls (T415), namespace `shadow`: `shadow.enabled` etc. in the registry /
 * MIDI targets, rows of the inspector's Shadow section (generated from these declarations). Read
 * every frame by the stage-3 view's shadow provider (render-graph `standard/shadow.ts`).
 */
import { createParamSet, getParam, type ParamSet } from '@render-riff/params';
import { SHADOW_PARAMS, type ShadowResolution, type ShadowSettings } from '@render-riff/features';

/** The declarations live in the catalogue (`packages/features`, X1-4). */
export { SHADOW_PARAMS };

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
