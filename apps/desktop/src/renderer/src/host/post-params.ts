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
  AA_PARAMS,
  BLOOM_PARAMS,
  DEFAULT_AA_SETTINGS,
  DEFAULT_BLOOM_SETTINGS,
  DEFAULT_FULL_PASS_SETTINGS,
  DEFAULT_GRADE_SETTINGS,
  DEFAULT_TONEMAP_SETTINGS,
  FULL_PASS_PARAM_DECLS,
  FULL_PASS_PARAMS,
  GRADE_PARAMS,
  TONEMAP_PARAMS,
  type AaSettings,
  type BloomSettings,
  type FullPassBlend,
  type FullPassMode,
  type FullPassSettings,
  type GradeSettings,
  type PostSettingsSource,
  type TonemapMode,
  type TonemapSettings,
} from '@render-riff/features';

/** The declarations live in the catalogue (`packages/features` post.ts, X1-4). */
export { AA_PARAMS, BLOOM_PARAMS, FULL_PASS_PARAM_DECLS, GRADE_PARAMS, TONEMAP_PARAMS };

export interface PostParams {
  bloom: ParamSet<typeof BLOOM_PARAMS.params>;
  tonemap: ParamSet<typeof TONEMAP_PARAMS.params>;
  grade: ParamSet<typeof GRADE_PARAMS.params>;
  fullpass: ParamSet<typeof FULL_PASS_PARAM_DECLS.params>;
  aa: ParamSet<typeof AA_PARAMS.params>;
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
  /** G5P3: the params of the project's post passes (in `registry` too, not in `sets`). */
  passes: PostPassSets;
}

/**
 * G5P3: one ParamSet per file of `post/` (`post.<id>.*`, host/post-passes.ts). They come and go
 * while the app runs, so whoever keeps a registry of its own follows them (`followPostPassSets`).
 */
export type PostPassSets = {
  readonly sets: Set<ParamSet>;
  /** Moves when an id starts or stops to resolve (a set came, went or got other params). */
  revision: number;
  readonly listeners: Set<() => void>;
};

/** Register the params of one pass. Returns the removal. */
export function addPostPassSet(p: PostParams, set: ParamSet): () => void {
  const unregister = registerParamSet(p.registry, set);
  p.passes.sets.add(set);
  notePostPassSets(p);
  return () => {
    if (!p.passes.sets.delete(set)) return;
    unregister();
    notePostPassSets(p);
  };
}

/** The sets or their params changed. */
export function notePostPassSets(p: PostParams): void {
  p.passes.revision++;
  for (const l of [...p.passes.listeners]) l();
}

/** Keep the passes' sets registered in `into`, now and later. Returns the end of it. */
export function followPostPassSets(p: PostParams, into: ParamRegistry): () => void {
  const held = new Map<ParamSet, () => void>();
  const follow = () => {
    for (const [set, remove] of [...held])
      if (!p.passes.sets.has(set)) {
        remove();
        held.delete(set);
      }
    for (const set of p.passes.sets) if (!held.has(set)) held.set(set, registerParamSet(into, set));
  };
  follow();
  p.passes.listeners.add(follow);
  return () => void p.passes.listeners.delete(follow);
}

export function createPostParams(): PostParams {
  const bloom = createParamSet(BLOOM_PARAMS);
  const tonemap = createParamSet(TONEMAP_PARAMS);
  const grade = createParamSet(GRADE_PARAMS);
  const fullpass = createParamSet(FULL_PASS_PARAM_DECLS);
  const aa = createParamSet(AA_PARAMS);
  const registry = createParamRegistry();
  registerParamSet(registry, bloom);
  registerParamSet(registry, tonemap);
  registerParamSet(registry, grade);
  registerParamSet(registry, fullpass);
  registerParamSet(registry, aa);
  const passes: PostPassSets = { sets: new Set(), revision: 0, listeners: new Set() };
  return {
    passes,
    bloom,
    tonemap,
    grade,
    fullpass,
    aa,
    sets: [bloom, tonemap, grade, fullpass, aa],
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
      resetParams(aa);
      for (const set of passes.sets) resetParams(set);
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

/** `aa.fxaa` as the host reads it each frame (decides which encode a view runs, T420). */
export function fxaaOn(p: PostParams): boolean {
  return getParam(p.aa, 'fxaa') === true;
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
  const aaV = paramValues(p.aa);
  const aaOut: AaSettings = { ...DEFAULT_AA_SETTINGS };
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
    aa: () => {
      aaOut.fxaa = aaV.fxaa;
      return aaOut;
    },
  };
}

/** Fixed settings (probes, tests). */
export function fixedPostSettings(
  bloom: Partial<BloomSettings> = {},
  tonemap: Partial<TonemapSettings> = {},
  grade: Partial<GradeSettings> = {},
): PostSettingsSource {
  const b = { ...DEFAULT_BLOOM_SETTINGS, ...bloom };
  const t = { ...DEFAULT_TONEMAP_SETTINGS, ...tonemap };
  const gr = { ...DEFAULT_GRADE_SETTINGS, ...grade };
  return { bloom: () => b, tonemap: () => t, grade: () => gr };
}
