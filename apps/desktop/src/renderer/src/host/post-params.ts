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
import {
  defineParams,
  ParamRegistry,
  ParamSet,
  type ParamValue,
  createParamSet,
  setParamAny,
  getParam,
  resetParams,
  paramValues,
  createParamRegistry,
  registerParamSet,
  resolveParam,
  listParams,
} from '@render-riff/params';
import {
  BLOOM_MAX_LEVELS,
  DEFAULT_BLOOM_SETTINGS,
  DEFAULT_FULL_PASS_SETTINGS,
  DEFAULT_GRADE_SETTINGS,
  DEFAULT_TONEMAP_SETTINGS,
  FULL_PASS_BLENDS,
  FULL_PASS_MODES,
  FULL_PASS_PARAMS,
  TONEMAP_MODES,
  type BloomSettings,
  type FullPassBlend,
  type FullPassMode,
  type FullPassSettings,
  type GradeSettings,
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

const G = DEFAULT_GRADE_SETTINGS;

/**
 * The built-in grade operations (T409): Recolor, Blackout, Vignette, chromatic aberration, LUT
 * strength, and `user0..3` = `rrParam(0..3)` of the user `grade()` slot. Math: grade-math.ts.
 */
export const GRADE_PARAMS = defineParams('grade', [
  {
    id: 'recolor.enabled',
    label: 'recolor',
    group: 'grade',
    type: 'bool',
    default: G.recolor.enabled,
    midi: true,
  },
  {
    id: 'recolor.amount',
    label: 'recolor amount',
    group: 'grade',
    type: 'float',
    default: G.recolor.amount,
    min: 0,
    max: 1,
    midi: true,
    description: 'Mix of the luminance-mapped gradient over the picture.',
  },
  {
    id: 'recolor.dark',
    label: 'recolor dark',
    group: 'grade',
    type: 'color',
    default: G.recolor.dark,
  },
  {
    id: 'recolor.mid',
    label: 'recolor mid',
    group: 'grade',
    type: 'color',
    default: G.recolor.mid,
  },
  {
    id: 'recolor.light',
    label: 'recolor light',
    group: 'grade',
    type: 'color',
    default: G.recolor.light,
  },
  {
    id: 'blackout',
    label: 'blackout',
    group: 'grade',
    type: 'float',
    default: G.blackout,
    min: 0,
    max: 1,
    midi: true,
    description: 'Fade to black (1 = black).',
  },
  {
    id: 'vignette.intensity',
    label: 'vignette',
    group: 'grade',
    type: 'float',
    default: G.vignette.intensity,
    min: 0,
    max: 1,
    midi: true,
  },
  {
    id: 'vignette.smoothness',
    label: 'vignette smoothness',
    group: 'grade',
    type: 'float',
    default: G.vignette.smoothness,
    min: 0,
    max: 1,
    midi: true,
    description: 'Width of the falloff (0 = only the very corners, 1 = from the centre).',
  },
  {
    id: 'ca.amount',
    label: 'chromatic aberration',
    group: 'grade',
    type: 'float',
    default: G.ca.amount,
    min: 0,
    max: 0.05,
    midi: true,
    description: 'Red / blue split in UV units (0.01 = 1 % of the width at the edge).',
  },
  {
    id: 'ca.radial',
    label: 'CA radial',
    group: 'grade',
    type: 'float',
    default: G.ca.radial,
    min: 0,
    max: 1,
    midi: true,
    description: '0 = constant horizontal split, 1 = grows from the centre.',
  },
  {
    id: 'lut.strength',
    label: 'LUT',
    group: 'grade',
    type: 'float',
    default: G.lutStrength,
    min: 0,
    max: 1,
    midi: true,
    description: 'Mix of the 3D LUT (.cube, command grade.lut) over the picture.',
  },
  ...[0, 1, 2, 3].map((i) => ({
    id: `user${i}`,
    label: `grade user ${i}`,
    group: 'grade',
    type: 'float' as const,
    default: 0,
    min: 0,
    max: 1,
    midi: true,
    description: `rrParam(${i}) in the user grade() slot.`,
  })),
]);

const F = DEFAULT_FULL_PASS_SETTINGS;

/** The full fragment-shader pass (T409): placement, blend, own resolution scale, `rrParam(0..7)`. */
export const FULL_PASS_PARAM_DECLS = defineParams('fullpass', [
  {
    id: 'enabled',
    label: 'full pass',
    group: 'fullpass',
    type: 'bool',
    default: F.enabled,
    midi: true,
  },
  {
    id: 'mode',
    label: 'placement',
    group: 'fullpass',
    type: 'enum',
    default: F.mode,
    options: FULL_PASS_MODES,
    description:
      'scene = before bloom (linear HDR, replaces / adds to the scene); post = after the tonemap.',
  },
  {
    id: 'blend',
    label: 'blend',
    group: 'fullpass',
    type: 'enum',
    default: F.blend,
    options: FULL_PASS_BLENDS,
    description: 'replace = the shader output overwrites the target; add = added to it.',
  },
  {
    id: 'scale',
    label: 'scale',
    group: 'fullpass',
    type: 'float',
    default: F.scale,
    min: 0.25,
    max: 1,
    step: 0.25,
    description: "The pass's own resolution scale (decision 0011 #13).",
  },
  ...Array.from({ length: FULL_PASS_PARAMS }, (_, i) => ({
    id: `p${i}`,
    label: `full pass p${i}`,
    group: 'fullpass',
    type: 'float' as const,
    default: 0,
    min: 0,
    max: 1,
    midi: true,
    description: `rrParam(${i}) in the full pass shader.`,
  })),
]);

export interface PostParams {
  bloom: ParamSet<typeof BLOOM_PARAMS.params>;
  tonemap: ParamSet<typeof TONEMAP_PARAMS.params>;
  grade: ParamSet<typeof GRADE_PARAMS.params>;
  fullpass: ParamSet<typeof FULL_PASS_PARAM_DECLS.params>;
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
  const bloom = createParamSet(BLOOM_PARAMS);
  const tonemap = createParamSet(TONEMAP_PARAMS);
  const grade = createParamSet(GRADE_PARAMS);
  const fullpass = createParamSet(FULL_PASS_PARAM_DECLS);
  const registry = createParamRegistry();
  registerParamSet(registry, bloom);
  registerParamSet(registry, tonemap);
  registerParamSet(registry, grade);
  registerParamSet(registry, fullpass);
  return {
    bloom,
    tonemap,
    grade,
    fullpass,
    sets: [bloom, tonemap, grade, fullpass],
    registry,
    set(id, value) {
      const r = resolveParam(registry, id);
      if (!r) return false;
      setParamAny(r.set, r.param, value);
      return true;
    },
    values() {
      const out: Record<string, ParamValue> = {};
      for (const p of listParams(registry)) out[p.id] = getParam(p.set, p.decl.id) as ParamValue;
      return out;
    },
    reset() {
      resetParams(bloom);
      resetParams(tonemap);
      resetParams(grade);
      resetParams(fullpass);
    },
  };
}

/** The settings the standard post passes read every frame (no allocation per read). */
/**
 * V402: the same source, but a view whose `bloomOn(view)` is false gets no bloom term in its
 * tonemap (the scene view's Bloom Show Flag). Other views and every other setting are unchanged.
 */
export function viewBloomPostSettings(
  src: PostSettingsSource,
  bloomOn: (view: string) => boolean,
): PostSettingsSource {
  const off: BloomSettings = { ...DEFAULT_BLOOM_SETTINGS, enabled: false };
  return {
    ...src,
    bloomFor: (view) => {
      const b = src.bloom();
      if (bloomOn(view)) return b;
      Object.assign(off, b, { enabled: false });
      return off;
    },
  };
}

export function postSettings(p: PostParams): PostSettingsSource {
  const b = paramValues(p.bloom);
  const t = paramValues(p.tonemap);
  const bloomOut: BloomSettings = { ...DEFAULT_BLOOM_SETTINGS };
  const toneOut: TonemapSettings = { ...DEFAULT_TONEMAP_SETTINGS };
  const g = paramValues(p.grade);
  const gAny = g as unknown as Record<string, number>;
  const gradeOut: GradeSettings = {
    ...DEFAULT_GRADE_SETTINGS,
    recolor: { ...DEFAULT_GRADE_SETTINGS.recolor },
    vignette: { ...DEFAULT_GRADE_SETTINGS.vignette },
    ca: { ...DEFAULT_GRADE_SETTINGS.ca },
    user: [0, 0, 0, 0],
  };
  const userOut = gradeOut.user as [number, number, number, number];
  const fv = paramValues(p.fullpass);
  const fvAny = fv as unknown as Record<string, number>;
  const fullParams: number[] = new Array<number>(FULL_PASS_PARAMS).fill(0);
  const fullOut: FullPassSettings = { ...DEFAULT_FULL_PASS_SETTINGS, params: fullParams };
  const fullKeys = fullParams.map((_, i) => `p${i}` as const);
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
    grade: () => {
      gradeOut.recolor.enabled = g['recolor.enabled'];
      gradeOut.recolor.amount = g['recolor.amount'];
      gradeOut.recolor.dark = g['recolor.dark'];
      gradeOut.recolor.mid = g['recolor.mid'];
      gradeOut.recolor.light = g['recolor.light'];
      gradeOut.blackout = g.blackout;
      gradeOut.vignette.intensity = g['vignette.intensity'];
      gradeOut.vignette.smoothness = g['vignette.smoothness'];
      gradeOut.ca.amount = g['ca.amount'];
      gradeOut.ca.radial = g['ca.radial'];
      gradeOut.lutStrength = g['lut.strength'];
      for (let i = 0; i < 4; i++) userOut[i] = gAny[`user${i}`] ?? 0;
      return gradeOut;
    },
    fullPass: () => {
      fullOut.enabled = fv.enabled;
      fullOut.mode = fv.mode as FullPassMode;
      fullOut.blend = fv.blend as FullPassBlend;
      fullOut.scale = fv.scale;
      for (let i = 0; i < fullKeys.length; i++) fullParams[i] = fvAny[fullKeys[i]!] ?? 0;
      return fullOut;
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
  return { bloom: () => b, tonemap: () => t, grade: () => DEFAULT_GRADE_SETTINGS };
}
