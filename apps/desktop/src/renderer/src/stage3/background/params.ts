/**
 * Background pass parameters, declared with @render-riff/params (range, default, MIDI-bindable,
 * liveSafe) so MIDI targets, presets and the later inspector drive them by id without knowing
 * the pass. Packed into a 32-byte uniform (BG_PARAMS_WGSL, background/shaders.ts).
 */
import { defineParams, ParamSet, type ParamValues, createParamSet } from '@render-riff/params';

/** Cycle order of the debug key (B). `points` shows the T302 depth test pattern in phone view. */
export const BACKGROUND_DEBUG_MODES = ['off', 'depth', 'occlusion', 'points'] as const;
export type BackgroundDebug = (typeof BACKGROUND_DEBUG_MODES)[number];

/**
 * The background pass's adjustable values (@render-riff/params). Registry namespace
 * `background`, so MIDI targets / presets address them as `background.frontFill` etc.
 */
export const BACKGROUND_PARAMS = defineParams('background', [
  {
    id: 'frontFill',
    label: 'person opacity',
    group: 'background',
    type: 'float',
    default: 1,
    min: 0,
    max: 1,
    midi: true,
    description:
      'Opacity of person-mask pixels (stochastic discard; kept pixels write real depth).',
  },
  {
    id: 'backFill',
    label: 'background opacity',
    group: 'background',
    type: 'float',
    default: 1,
    min: 0,
    max: 1,
    midi: true,
    description: 'Opacity of the rest of the real image.',
  },
  {
    id: 'minConfidence',
    label: 'min depth confidence',
    group: 'background',
    type: 'int',
    default: 1,
    min: 0,
    max: 2,
    midi: true,
    description: 'ARConfidenceLevel below which depth counts as missing (0 all, 1 medium, 2 high).',
  },
  {
    id: 'depthMinWeight',
    label: 'depth write min 1st-person',
    group: 'background',
    type: 'float',
    default: 0.999,
    min: 0,
    max: 1,
    midi: true,
    liveSafe: false,
    description: 'firstPersonWeight below which the background writes FAR depth (depth.ts).',
  },
  {
    id: 'debug',
    label: 'debug view',
    group: 'debug',
    type: 'enum',
    default: 'off',
    options: BACKGROUND_DEBUG_MODES,
    liveSafe: false,
    description: 'off / depth / occlusion / points (key B cycles).',
  },
]);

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
