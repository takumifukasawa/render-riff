/**
 * CPU reference implementations of the post chain's math (decision 0011 #15 - #18) and the WGSL
 * generated from the same constants, so the GPU passes and the tests share one source:
 *
 * - tonemap curves (ACES Stephen Hill fit, Narkowicz ACES fit, Khronos PBR Neutral, none = clamp);
 * - the bloom bright pass (threshold + quadratic soft knee), the Karis weight (Jimenez,
 *   SIGGRAPH 2014: 1 / (1 + luma) against fireflies; ref:
 *   http://www.iryoku.com/next-generation-post-processing-in-call-of-duty-advanced-warfare),
 *   separable Gaussian weights, the level weights from `spread`;
 * - the NaN / Inf guard (non-finite -> finite, clamped to [0, POST_MAX]).
 *
 * Written from the published formulas only (no engine code copied). Plain functions.
 */

/** Largest value the post chain keeps (half float max is 65504; headroom for sums). */
export const POST_MAX = 10000;

/** Rec.709 luma weights (linear). */
export const LUMA = [0.2126, 0.7152, 0.0722] as const;

export type Rgb = readonly [number, number, number];

export const luma = (c: Rgb): number => c[0] * LUMA[0] + c[1] * LUMA[1] + c[2] * LUMA[2];

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const saturate = (x: number) => clamp(x, 0, 1);

/** NaN / -Inf -> 0, +Inf -> POST_MAX, then clamped to [0, POST_MAX] (the GPU `finite3`). */
export function finite(x: number): number {
  if (Number.isNaN(x)) return 0;
  if (x === Infinity) return POST_MAX;
  return clamp(x, 0, POST_MAX);
}

// --- tonemap ------------------------------------------------------------------------------------

export const TONEMAP_MODES = ['aces', 'narkowicz', 'neutral', 'none'] as const;
export type TonemapMode = (typeof TONEMAP_MODES)[number];

/**
 * Stephen Hill's ACES fit: sRGB-linear -> ACES AP1-ish input matrix (rows).
 * ref: Stephen Hill's ACES fit via MJP / David Neubelt, BakingLab ACES.hlsl (MIT, Copyright (c) 2016 MJP), https://github.com/TheRealMJP/BakingLab; matrices + RRTAndODTFit constants copied, see THIRD_PARTY_NOTICES.md
 */
export const ACES_INPUT: readonly Rgb[] = [
  [0.59719, 0.35458, 0.04823],
  [0.076, 0.90834, 0.01566],
  [0.0284, 0.13383, 0.83777],
];
/** ... and back to sRGB-linear after the RRT + ODT fit (rows). */
export const ACES_OUTPUT: readonly Rgb[] = [
  [1.60475, -0.53108, -0.07367],
  [-0.10208, 1.10813, -0.00605],
  [-0.00327, -0.07276, 1.07602],
];

const mul = (m: readonly Rgb[], c: Rgb): Rgb => [
  m[0]![0] * c[0] + m[0]![1] * c[1] + m[0]![2] * c[2],
  m[1]![0] * c[0] + m[1]![1] * c[1] + m[1]![2] * c[2],
  m[2]![0] * c[0] + m[2]![1] * c[1] + m[2]![2] * c[2],
];

/** Hill's RRT + ODT rational fit (per channel). */
export const rrtOdtFit = (v: number): number =>
  (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081);

export function acesHill(c: Rgb): Rgb {
  const a = mul(ACES_INPUT, c);
  const b = mul(ACES_OUTPUT, [rrtOdtFit(a[0]), rrtOdtFit(a[1]), rrtOdtFit(a[2])]);
  return [saturate(b[0]), saturate(b[1]), saturate(b[2])];
}

/**
 * Krzysztof Narkowicz's ACES filmic fit (per channel, no pre-exposure).
 * ref: Krzysztof Narkowicz, "ACES Filmic Tone Mapping Curve" 2016, https://knarkowicz.wordpress.com/2016/01/06/aces-filmic-tone-mapping-curve/ (author: free to use under public domain CC0 or MIT); see THIRD_PARTY_NOTICES.md
 */
export const narkowiczChannel = (x: number): number =>
  saturate((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14));

export const narkowicz = (c: Rgb): Rgb => [
  narkowiczChannel(c[0]),
  narkowiczChannel(c[1]),
  narkowiczChannel(c[2]),
];

/**
 * Khronos PBR Neutral tone mapper (as specified by the Khronos 3D Commerce group).
 * ref: Khronos PBR Neutral, KhronosGroup/ToneMapping PBR_Neutral/pbrNeutral.glsl (Apache-2.0, Copyright 2024 The Khronos Group Inc.), https://github.com/KhronosGroup/ToneMapping; translated to TypeScript / WGSL, see THIRD_PARTY_NOTICES.md
 */
export function pbrNeutral(c: Rgb): Rgb {
  const start = 0.8 - 0.04;
  const desaturation = 0.15;
  const x = Math.min(c[0], c[1], c[2]);
  const offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
  let r = c[0] - offset;
  let g = c[1] - offset;
  let b = c[2] - offset;
  const peak = Math.max(r, g, b);
  if (peak >= start) {
    const d = 1 - start;
    const newPeak = 1 - (d * d) / (peak + d - start);
    const k = newPeak / peak;
    r *= k;
    g *= k;
    b *= k;
    const t = 1 - 1 / (desaturation * (peak - newPeak) + 1);
    r += (newPeak - r) * t;
    g += (newPeak - g) * t;
    b += (newPeak - b) * t;
  }
  return [saturate(r), saturate(g), saturate(b)];
}

/** EV stops -> linear multiplier. */
export const exposureScale = (ev: number): number => 2 ** ev;

/** The tonemap pass on one colour: guard, exposure, curve (display-linear [0, 1] out). */
export function tonemap(c: Rgb, mode: TonemapMode, exposureEv = 0): Rgb {
  const k = exposureScale(exposureEv);
  const x: Rgb = [finite(c[0]) * k, finite(c[1]) * k, finite(c[2]) * k];
  switch (mode) {
    case 'aces':
      return acesHill(x);
    case 'narkowicz':
      return narkowicz(x);
    case 'neutral':
      return pbrNeutral(x);
    case 'none':
      return [saturate(x[0]), saturate(x[1]), saturate(x[2])];
  }
}

export const tonemapModeIndex = (m: TonemapMode): number => TONEMAP_MODES.indexOf(m);

// --- bloom --------------------------------------------------------------------------------------

/**
 * Bright pass with a quadratic soft knee: 0 below `threshold - knee`, `c * (br - t) / br` above
 * `threshold + knee`, a C1 quadratic in between (`br` = max channel). `knee` is absolute
 * (the pass uses `threshold * kneeFraction`). `knee = 0` = hard threshold.
 */
export function brightPass(c: Rgb, threshold: number, knee: number): Rgb {
  const br = Math.max(c[0], c[1], c[2]);
  let soft = clamp(br - threshold + knee, 0, 2 * knee);
  soft = (soft * soft) / (4 * knee + 1e-5);
  const k = Math.max(soft, br - threshold) / Math.max(br, 1e-5);
  return [c[0] * k, c[1] * k, c[2] * k];
}

/** Karis weight of a sample (Jimenez 2014): bright outliers weigh less. */
export const karisWeight = (c: Rgb): number => 1 / (1 + luma(c));

/**
 * Normalised 1D Gaussian taps for offsets -radius..radius (index 0 = offset -radius). The blur
 * runs once horizontally and once vertically per bloom level (separable).
 */
export function gaussianWeights(radius: number, sigma: number): number[] {
  if (!(Number.isInteger(radius) && radius >= 0)) throw new Error('radius must be an integer >= 0');
  if (!(sigma > 0)) throw new Error('sigma must be > 0');
  const w = Array.from({ length: 2 * radius + 1 }, (_, i) => {
    const k = i - radius;
    return Math.exp(-(k * k) / (2 * sigma * sigma));
  });
  const sum = w.reduce((a, b) => a + b, 0);
  return w.map((x) => x / sum);
}

/** The blur kernel the bloom pass uses at every level (texels of that level). */
export const BLOOM_BLUR_RADIUS = 4;
export const BLOOM_BLUR_SIGMA = 2;
export const BLOOM_BLUR_WEIGHTS = gaussianWeights(BLOOM_BLUR_RADIUS, BLOOM_BLUR_SIGMA);

/** Most levels the bloom texture holds (mips of one texture). */
export const BLOOM_MAX_LEVELS = 8;

/**
 * Weight of each bloom level in the combine, from `spread` in [0, 1] (URP's "scatter" meaning: a
 * lerp from the finer to the coarser level at every step of the upsample chain): level i gets
 * `(1 - s) s^i`, the coarsest `s^(n-1)`. They sum to 1, so `intensity` alone scales the energy;
 * spread 0 = the finest level only, growing spread moves the weight to the coarser levels.
 */
export function bloomLevelWeights(spread: number, levels: number): number[] {
  if (!(Number.isInteger(levels) && levels >= 1)) throw new Error('levels must be an integer >= 1');
  const s = clamp(Number.isFinite(spread) ? spread : 0, 0, 1);
  return Array.from({ length: levels }, (_, i) => (i === levels - 1 ? s ** i : (1 - s) * s ** i));
}

// --- WGSL ---------------------------------------------------------------------------------------

const f = (x: number) => {
  const s = String(x);
  return /[.eE]/.test(s) ? s : `${s}.0`;
};
const v3 = (c: Rgb) => `vec3f(${c.map(f).join(', ')})`;

/**
 * Shared WGSL: `finite3` (the NaN / Inf guard, by bit pattern: a `x != x` test may be folded
 * away by fast-math compilers), `luma`, the tonemap curves and the full-screen triangle `vs`.
 */
export const POST_COMMON_WGSL = /* wgsl */ `
const POST_MAX: f32 = ${f(POST_MAX)};

fn finite3(c: vec3f) -> vec3f {
  let b = bitcast<vec3u>(c);
  let bad = (b & vec3u(0x7f800000u)) == vec3u(0x7f800000u);
  let posInf = bad & ((b & vec3u(0x807fffffu)) == vec3u(0u));
  let v = select(c, vec3f(0.0), bad);
  return clamp(select(v, vec3f(POST_MAX), posInf), vec3f(0.0), vec3f(POST_MAX));
}

fn luma(c: vec3f) -> f32 { return dot(c, ${v3(LUMA)}); }

// ref: Stephen Hill's ACES fit via MJP / David Neubelt, BakingLab ACES.hlsl (MIT, Copyright (c) 2016 MJP), https://github.com/TheRealMJP/BakingLab; matrices + RRTAndODTFit constants copied, see THIRD_PARTY_NOTICES.md
fn rrtOdtFit(v: vec3f) -> vec3f {
  return (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081);
}

fn acesHill(c: vec3f) -> vec3f {
  let a = vec3f(dot(${v3(ACES_INPUT[0]!)}, c), dot(${v3(ACES_INPUT[1]!)}, c), dot(${v3(ACES_INPUT[2]!)}, c));
  let r = rrtOdtFit(a);
  let b = vec3f(dot(${v3(ACES_OUTPUT[0]!)}, r), dot(${v3(ACES_OUTPUT[1]!)}, r), dot(${v3(ACES_OUTPUT[2]!)}, r));
  return saturate(b);
}

// ref: Krzysztof Narkowicz, "ACES Filmic Tone Mapping Curve" 2016, https://knarkowicz.wordpress.com/2016/01/06/aces-filmic-tone-mapping-curve/ (author: free to use under public domain CC0 or MIT); see THIRD_PARTY_NOTICES.md
fn narkowicz(x: vec3f) -> vec3f {
  return saturate((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14));
}

// ref: Khronos PBR Neutral, KhronosGroup/ToneMapping PBR_Neutral/pbrNeutral.glsl (Apache-2.0, Copyright 2024 The Khronos Group Inc.), https://github.com/KhronosGroup/ToneMapping; translated to TypeScript / WGSL, see THIRD_PARTY_NOTICES.md
fn pbrNeutral(cIn: vec3f) -> vec3f {
  let start = 0.8 - 0.04;
  let desaturation = 0.15;
  let x = min(cIn.r, min(cIn.g, cIn.b));
  let offset = select(0.04, x - 6.25 * x * x, x < 0.08);
  var c = cIn - offset;
  let peak = max(c.r, max(c.g, c.b));
  if (peak >= start) {
    let d = 1.0 - start;
    let newPeak = 1.0 - d * d / (peak + d - start);
    c = c * (newPeak / peak);
    let t = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);
    c = mix(c, vec3f(newPeak), t);
  }
  return saturate(c);
}

/** mode: ${TONEMAP_MODES.map((m, i) => `${i} = ${m}`).join(', ')} */
fn tonemapCurve(c: vec3f, mode: u32) -> vec3f {
  switch mode {
    case 0u: { return acesHill(c); }
    case 1u: { return narkowicz(c); }
    case 2u: { return pbrNeutral(c); }
    default: { return saturate(c); }
  }
}

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0);
}
`;

/** The Gaussian taps as a WGSL constant array (`BLUR_W`, `BLUR_R`). */
export const BLUR_WGSL = /* wgsl */ `
const BLUR_R: i32 = ${BLOOM_BLUR_RADIUS};
const BLUR_W = array<f32, ${BLOOM_BLUR_WEIGHTS.length}>(${BLOOM_BLUR_WEIGHTS.map((w) => w.toPrecision(9)).join(', ')});
`;
