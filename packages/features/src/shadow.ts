/**
 * Directional shadow declarations (catalogue feature `shadows.directional`; X1-4, decision 0030
 * §2): the settings the shadow provider reads every frame, its defaults and the param
 * declarations (namespace `shadow`: `shadow.enabled`, ... in the registry / MIDI targets, rows of
 * the inspector's Shadow section). The WebGPU provider is render-graph `standard/shadow.ts`; the
 * app's param set is `stage3/scene/shadow-params.ts`.
 */
import { defineParams } from '@render-riff/params';

export const SHADOW_RESOLUTIONS = ['1024', '2048', '4096'] as const;
export type ShadowResolution = (typeof SHADOW_RESOLUTIONS)[number];

export interface ShadowSettings {
  enabled: boolean;
  resolution: ShadowResolution;
  /** Constant depth bias, in shadow texels (world size of one texel along the light). */
  bias: number;
  /** Receiver offset along its normal, in shadow texels. */
  normalBias: number;
  /** PCF kernel radius in texels (0..4; taps = (2 r + 1)^2, each a 2x2 hardware compare). */
  pcfRadius: number;
  /** Fitted frustum slice length from the game camera (m). */
  distance: number;
}

export const DEFAULT_SHADOW: ShadowSettings = {
  enabled: true,
  resolution: '2048',
  bias: 1,
  normalBias: 1.5,
  pcfRadius: 1,
  distance: 20,
};

export const MAX_PCF_RADIUS = 4;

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
