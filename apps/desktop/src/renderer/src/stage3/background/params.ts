/**
 * Background pass parameters, declared with @render-riff/params (range, default, MIDI-bindable,
 * liveSafe) so MIDI targets, presets and the later inspector drive them by id without knowing
 * the pass. Packed into a 32-byte uniform (BG_PARAMS_WGSL, background/shaders.ts).
 */
import { ParamSet, type ParamValues, createParamSet } from '@render-riff/params';
import {
  BACKGROUND_DEBUG_MODES,
  BACKGROUND_PARAMS,
  type BackgroundDebug,
} from '@render-riff/features';

/** Declarations + defaults: the catalogue's (`@render-riff/features` background.ts, X1-5). */
export { BACKGROUND_DEBUG_MODES, BACKGROUND_PARAMS } from '@render-riff/features';
export type { BackgroundDebug } from '@render-riff/features';

export type BackgroundParams = ParamValues<typeof BACKGROUND_PARAMS.params>;
export type BackgroundParamSet = ParamSet<typeof BACKGROUND_PARAMS.params>;

export function createBackgroundParams(initial?: Partial<BackgroundParams>): BackgroundParamSet {
  return createParamSet(BACKGROUND_PARAMS, initial);
}

export const BG_PARAMS_BYTES = 32;

/** [frontFill, backFill, minConfidence, depthMinWeight, debug, seed, 0, 0] */
export function packBackgroundParams(
  p: Readonly<BackgroundParams>,
  seed = 0,
  out = new ArrayBuffer(BG_PARAMS_BYTES),
): ArrayBuffer {
  const f = new Float32Array(out, 0, 4);
  f.set([p.frontFill, p.backFill, p.minConfidence, p.depthMinWeight]);
  new Uint32Array(out, 16, 4).set([BACKGROUND_DEBUG_MODES.indexOf(p.debug), seed >>> 0, 0, 0]);
  return out;
}

export function nextDebugMode(d: BackgroundDebug): BackgroundDebug {
  const i = BACKGROUND_DEBUG_MODES.indexOf(d);
  return BACKGROUND_DEBUG_MODES[(i + 1) % BACKGROUND_DEBUG_MODES.length]!;
}
