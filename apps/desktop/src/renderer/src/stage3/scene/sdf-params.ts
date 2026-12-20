/**
 * SDF object controls (T416), namespace `sdf`: `sdf.enabled` etc. in the registry / MIDI
 * targets, rows of the inspector's SDF section (generated from these declarations). Read every
 * frame by the stage-3 view's SDF pass (render-graph `standard/sdf.ts`).
 */
import { createParamSet, getParam, type ParamSet } from '@render-riff/params';
import { SDF_PARAMS, type SdfSettings } from '@render-riff/features';

/** The declarations live in the catalogue (`packages/features`, X1-4). */
export { SDF_PARAMS };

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
