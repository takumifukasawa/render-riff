/**
 * The host post chain's params (T407, decision 0011 #17 / #18), registry namespaces `bloom` and
 * `tonemap` (global ids `bloom.threshold`, `tonemap.mode`, ...), MIDI-bindable like the other
 * params. One set per page (the host graph's post passes read them every frame, every view).
 *
 * Defaults (also in docs/architecture.md "Post"): bloom on, threshold 1, knee 0.5, intensity 1,
 * spread 0.7, tint white, 7 levels; tonemap ACES (Hill fit), exposure 0 EV. LiMixer's URP values
 * (threshold 1, intensity 2, scatter 0.8, 7 iterations, ACES) are inside the ranges; the look
 * comparison (T408) tunes them.
 */
import { defineParams, ParamRegistry, ParamSet, type ParamValue } from '@render-riff/params';
import {
  BLOOM_MAX_LEVELS,
  DEFAULT_BLOOM_SETTINGS,
  DEFAULT_TONEMAP_SETTINGS,
  TONEMAP_MODES,
  type BloomSettings,
  type PostSettingsSource,
  type TonemapMode,
  type TonemapSettings,
} from '@render-riff/render-graph/standard';

const B = DEFAULT_BLOOM_SETTINGS;
const T = DEFAULT_TONEMAP_SETTINGS;

export const BLOOM_PARAMS = defineParams('bloom', [
  { id: 'enabled', label: 'bloom', group: 'post', type: 'bool', default: B.enabled, midi: true },
  {
    id: 'threshold',
    label: 'threshold',
    group: 'post',
    type: 'float',
    default: B.threshold,
    min: 0,
    max: 10,
    midi: true,
    description: 'Bright pass: scene-linear max channel where the bloom starts (soft knee below).',
  },
  {
    id: 'knee',
    label: 'knee',
    group: 'post',
    type: 'float',
    default: B.knee,
    min: 0,
    max: 1,
    midi: true,
    description: 'Soft knee as a fraction of the threshold (0 = hard cut).',
  },
  {
    id: 'intensity',
    label: 'intensity',
    group: 'post',
    type: 'float',
    default: B.intensity,
    min: 0,
    max: 10,
    midi: true,
    description: 'Scale of the added bloom energy (the level weights sum to 1).',
  },
  {
    id: 'spread',
    label: 'spread',
    group: 'post',
    type: 'float',
    default: B.spread,
    min: 0,
    max: 1,
    midi: true,
    description: 'URP "scatter": 0 = tight (finest level only), 1 = widest (coarsest level only).',
  },
  {
    id: 'tint',
    label: 'tint',
    group: 'post',
    type: 'color',
    default: B.tint,
    max: 4,
    description: 'Linear RGB multiplier of the bloom.',
  },
  {
    id: 'levels',
    label: 'levels',
    group: 'post',
    type: 'int',
    default: B.levels,
    min: 1,
    max: BLOOM_MAX_LEVELS,
    midi: true,
    description: 'Blur levels (mips of half the render size); more = wider glow.',
  },
]);

export const TONEMAP_PARAMS = defineParams('tonemap', [
  {
    id: 'mode',
    label: 'tonemap',
    group: 'post',
    type: 'enum',
    default: T.mode,
    options: TONEMAP_MODES,
    midi: true,
    description:
      'aces = ACES (Hill fit), narkowicz = ACES fit (Narkowicz), neutral = Khronos PBR Neutral, none = clamp.',
  },
  {
    id: 'exposure',
    label: 'exposure',
    group: 'post',
    type: 'float',
    default: T.exposure,
    min: -8,
    max: 8,
    midi: true,
    unit: 'EV',
    description: 'Scene exposure before the tonemap curve (EV stops).',
  },
]);

export interface PostParams {
  bloom: ParamSet<typeof BLOOM_PARAMS.params>;
  tonemap: ParamSet<typeof TONEMAP_PARAMS.params>;
  /** Both sets (register them where MIDI bindings resolve). */
  sets: readonly ParamSet[];
  /** Registry of the two sets (`bloom.*`, `tonemap.*`). */
  registry: ParamRegistry;
  /** Set a param by global id; false = not a post param. Throws on a bad value. */
  set(id: string, value: ParamValue): boolean;
  /** Every post param by global id (HUD). */
  values(): Record<string, ParamValue>;
  /** Back to the defaults. */
  reset(): void;
}

export function createPostParams(): PostParams {
  const bloom = new ParamSet(BLOOM_PARAMS);
  const tonemap = new ParamSet(TONEMAP_PARAMS);
  const registry = new ParamRegistry();
  registry.register(bloom);
  registry.register(tonemap);
  return {
    bloom,
    tonemap,
    sets: [bloom, tonemap],
    registry,
    set(id, value) {
      const r = registry.resolve(id);
      if (!r) return false;
      r.set.setAny(r.param, value);
      return true;
    },
    values() {
      const out: Record<string, ParamValue> = {};
      for (const p of registry.list()) out[p.id] = p.set.get(p.decl.id) as ParamValue;
      return out;
    },
    reset() {
      bloom.reset();
      tonemap.reset();
    },
  };
}

/** The settings the standard post passes read every frame (no allocation per read). */
export function postSettings(p: PostParams): PostSettingsSource {
  const b = p.bloom.values();
  const t = p.tonemap.values();
  const bloomOut: BloomSettings = { ...DEFAULT_BLOOM_SETTINGS };
  const toneOut: TonemapSettings = { ...DEFAULT_TONEMAP_SETTINGS };
  return {
    bloom: () => {
      bloomOut.enabled = b.enabled;
      bloomOut.threshold = b.threshold;
      bloomOut.knee = b.knee;
      bloomOut.intensity = b.intensity;
      bloomOut.spread = b.spread;
      bloomOut.tint = b.tint;
      bloomOut.levels = b.levels;
      return bloomOut;
    },
    tonemap: () => {
      toneOut.mode = t.mode as TonemapMode;
      toneOut.exposure = t.exposure;
      return toneOut;
    },
  };
}

/** Fixed settings (probes, tests). */
export function fixedPostSettings(
  bloom: Partial<BloomSettings> = {},
  tonemap: Partial<TonemapSettings> = {},
): PostSettingsSource {
  const b = { ...DEFAULT_BLOOM_SETTINGS, ...bloom };
  const t = { ...DEFAULT_TONEMAP_SETTINGS, ...tonemap };
  return { bloom: () => b, tonemap: () => t };
}
