/**
 * Post chain declarations (catalogue features `post.bloom`, `post.tonemap`, `post.grade`,
 * `post.fullPass`; decision 0030 §2, moved from render-graph `standard/*` and the app's
 * `host/post-params.ts` in X1-4): the settings shapes a renderer reads every frame, their
 * defaults, and the param declarations (registry namespaces `bloom`, `tonemap`, `grade`,
 * `fullpass`; global ids `bloom.threshold`, ...). Plain data, no live state: the app creates the
 * param sets; the WebGPU passes (render-graph `standard/{bloom,tonemap,grade,full-pass}.ts`)
 * implement them.
 *
 * Defaults (also in docs/architecture.md "Post"): bloom on, threshold 1, knee 0.5, intensity 1,
 * spread 0.7, tint white, 7 levels; tonemap ACES (Hill fit), exposure 0 EV.
 */
import { defineParams } from '@render-riff/params';

type Rgb = readonly [number, number, number];

// --- bloom ---------------------------------------------------------------------------------------

/** Most levels the bloom texture holds (mips of one texture). */
export const BLOOM_MAX_LEVELS = 8;

export interface BloomSettings {
  enabled: boolean;
  /** Bright-pass threshold (linear scene value; max channel). */
  threshold: number;
  /** Soft knee as a fraction of the threshold (0 = hard). */
  knee: number;
  /** Added energy scale (linear). */
  intensity: number;
  /** 0..1: weight moves to the coarser levels as it grows (URP "scatter" meaning). */
  spread: number;
  /** Linear RGB multiplier of the bloom. */
  tint: Rgb;
  /** Levels (mips) used, 1..BLOOM_MAX_LEVELS (capped by the texture's mip count). */
  levels: number;
}

export const DEFAULT_BLOOM_SETTINGS: BloomSettings = {
  enabled: true,
  threshold: 1,
  knee: 0.5,
  intensity: 1,
  spread: 0.7,
  tint: [1, 1, 1],
  levels: 7,
};

// --- tonemap -------------------------------------------------------------------------------------

export const TONEMAP_MODES = ['aces', 'narkowicz', 'neutral', 'none'] as const;
export type TonemapMode = (typeof TONEMAP_MODES)[number];

export interface TonemapSettings {
  mode: TonemapMode;
  /** EV stops (0 = unchanged). */
  exposure: number;
}

export const DEFAULT_TONEMAP_SETTINGS: TonemapSettings = { mode: 'aces', exposure: 0 };

// --- grade ---------------------------------------------------------------------------------------

export interface GradeSettings {
  /** Recolor on / off and mix amount (0..1). */
  recolor: { enabled: boolean; amount: number; dark: Rgb; mid: Rgb; light: Rgb };
  /** Fade to black, 0..1. */
  blackout: number;
  vignette: { intensity: number; smoothness: number };
  ca: { amount: number; radial: number };
  /** 0 = LUT off. */
  lutStrength: number;
  /** `rrParam(0..3)` of the user `grade()` slot. */
  user: readonly [number, number, number, number];
}

export const DEFAULT_GRADE_SETTINGS: GradeSettings = {
  recolor: {
    enabled: false,
    amount: 1,
    dark: [0.02, 0.02, 0.08],
    mid: [0.6, 0.15, 0.35],
    light: [1, 0.9, 0.6],
  },
  blackout: 0,
  vignette: { intensity: 0, smoothness: 0.6 },
  ca: { amount: 0, radial: 1 },
  lutStrength: 0,
  user: [0, 0, 0, 0],
};

// --- full fragment pass --------------------------------------------------------------------------

export const FULL_PASS_MODES = ['scene', 'post'] as const;
export type FullPassMode = (typeof FULL_PASS_MODES)[number];
export const FULL_PASS_BLENDS = ['replace', 'add'] as const;
export type FullPassBlend = (typeof FULL_PASS_BLENDS)[number];
/** `rrParam(0..7)` of the full pass. */
export const FULL_PASS_PARAMS = 8;

// --- anti-aliasing -------------------------------------------------------------------------------

/** Screen-space anti-aliasing after the grade (T420). Off by default (decision 0011 #20). */
export interface AaSettings {
  /** FXAA 3.x style edge smoothing, fused with the sRGB encode (render-graph `standard/fxaa.ts`). */
  fxaa: boolean;
}

export const DEFAULT_AA_SETTINGS: AaSettings = { fxaa: false };

export interface FullPassSettings {
  enabled: boolean;
  mode: FullPassMode;
  blend: FullPassBlend;
  /** Own resolution scale, (0, 1]. */
  scale: number;
  params: readonly number[];
}

export const DEFAULT_FULL_PASS_SETTINGS: FullPassSettings = {
  enabled: false,
  mode: 'scene',
  blend: 'replace',
  scale: 1,
  params: new Array<number>(FULL_PASS_PARAMS).fill(0),
};

/** What the post chain reads every frame (the app's params implement it). */
export interface PostSettingsSource {
  bloom(): BloomSettings;
  /**
   * V402: the bloom term one view's tonemap adds (the scene view's Show Flags). Absent = `bloom()`
   * for every view. The bloom pass itself is skipped per view with `View.exclude`.
   */
  bloomFor?(view: string): BloomSettings;
  tonemap(): TonemapSettings;
  /** Absent = grade defaults (everything off). */
  grade?(): GradeSettings;
  /** Absent = the full pass disabled. */
  fullPass?(): FullPassSettings;
  /** Absent = anti-aliasing off. */
  aa?(): AaSettings;
}

// --- param declarations --------------------------------------------------------------------------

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
 * strength, and `user0..3` = `rrParam(0..3)` of the user `grade()` slot.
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

const AA = DEFAULT_AA_SETTINGS;

/** Anti-aliasing (T420): one switch; the quality constants are fixed (fxaa-math.ts). */
export const AA_PARAMS = defineParams('aa', [
  {
    id: 'fxaa',
    label: 'FXAA',
    group: 'post',
    type: 'bool',
    default: AA.fxaa,
    midi: true,
    description: 'Edge smoothing after the grade (FXAA). Off = the encode runs untouched.',
  },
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
    label: 'full pass placement',
    group: 'fullpass',
    type: 'enum',
    default: F.mode,
    options: FULL_PASS_MODES,
    description:
      'scene = before bloom (linear HDR, replaces / adds to the scene); post = after the tonemap.',
  },
  {
    id: 'blend',
    label: 'full pass blend',
    group: 'fullpass',
    type: 'enum',
    default: F.blend,
    options: FULL_PASS_BLENDS,
    description: 'replace = the shader output overwrites the target; add = added to it.',
  },
  {
    id: 'scale',
    label: 'full pass scale',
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

/** Every post param declaration set, in registry order. */
export const POST_PARAM_SCHEMAS = [
  BLOOM_PARAMS,
  TONEMAP_PARAMS,
  GRADE_PARAMS,
  FULL_PASS_PARAM_DECLS,
  AA_PARAMS,
] as const;
