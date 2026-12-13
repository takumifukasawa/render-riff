/**
 * X1-5 (decision 0030 §2): the capture background pass's param declarations + defaults (registry
 * namespace `background`, so MIDI targets / presets address them as `background.frontFill` etc.).
 * The pass, its uniform packing and the param set live in the renderer
 * (`apps/desktop/src/renderer/src/stage3/background/`).
 */
import { defineParams } from '@render-riff/params';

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
