/**
 * Deferred lighting declarations (catalogue feature `lighting.deferred`; X1-4, decision 0030 §2):
 * the settings the lighting pass reads every frame, its defaults and the param declarations
 * (namespace `lighting`: `lighting.ambient`, ...). The WebGPU pass is render-graph
 * `standard/lighting.ts`; the app's param set is `stage3/scene/lighting-params.ts`.
 */
import { defineParams } from '@render-riff/params';

export interface LightingSettings {
  enabled: boolean;
  /** Ambient term scale (0 = off). */
  ambient: number;
  /** Direct light scale. */
  direct: number;
  /** V402: multiply the shadow factor (default true; the scene view's Shadows Show Flag). */
  shadows?: boolean;
}

export const DEFAULT_LIGHTING: LightingSettings = { enabled: true, ambient: 1, direct: 1 };

export const LIGHTING_PARAMS = defineParams('lighting', [
  {
    id: 'enabled',
    label: 'deferred lighting',
    group: 'lighting',
    type: 'bool',
    default: DEFAULT_LIGHTING.enabled,
    description: 'Light the G-buffer (off: lit surfaces show only their emissive).',
  },
  {
    id: 'direct',
    label: 'lights',
    group: 'lighting',
    type: 'float',
    default: DEFAULT_LIGHTING.direct,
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
    default: DEFAULT_LIGHTING.ambient,
    min: 0,
    max: 4,
    midi: true,
    description: 'Scale of the ambient term (cube-mip sky IBL).',
  },
]);
