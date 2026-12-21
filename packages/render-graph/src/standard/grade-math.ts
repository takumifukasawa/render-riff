/**
 * The built-in grade stage's math (decision 0011 #18; T409): CPU references and the WGSL written
 * from the same formulas, plus the settings and their uniform packing. Order inside the stage:
 *
 *   chromatic aberration (samples the source) -> Recolor -> LUT -> Vignette -> Blackout
 *
 * All values display-linear [0, 1] (after the tonemap). Written from the textbook definitions.
 *
 * - Recolor (LiMixer-style): the luminance (Rec.709, display-linear) picks a colour from a
 *   three-stop gradient (dark at 0, mid at 0.5, light at 1); `amount` mixes it over the original.
 * - Vignette: d = distance from the centre scaled so the corners are 1 (elliptical, follows the
 *   frame); `smoothstep(1 - smoothness, 1, d)` darkens by `intensity` (0 off, 1 black corners).
 * - Blackout: fade to black, `c * (1 - amount)`.
 * - Chromatic aberration: R is sampled at `uv + dir * amount`, B at `uv - dir * amount`;
 *   `dir = mix((1, 0), (uv - 0.5) * 2, radial)`: 0 = a constant horizontal split, 1 = growing
 *   from the centre.
 * - LUT: a 3D table (`.cube`) looked up with the sRGB-encoded colour (the usual authoring space),
 *   result decoded again; `strength` mixes it over the input.
 */
import { luma, type Rgb } from './post-math';
import { DEFAULT_GRADE_SETTINGS, type GradeSettings } from '@render-riff/features';

export { DEFAULT_GRADE_SETTINGS, type GradeSettings };

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const smoothstep = (e0: number, e1: number, x: number) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Gradient colour at luminance `l` (dark 0, mid 0.5, light 1). */
export function recolorGradient(l: number, dark: Rgb, mid: Rgb, light: Rgb): Rgb {
  const t = clamp(l, 0, 1);
  const [a, b, u] = t < 0.5 ? [dark, mid, t * 2] : [mid, light, (t - 0.5) * 2];
  return [mix(a[0], b[0], u), mix(a[1], b[1], u), mix(a[2], b[2], u)];
}

export function recolor(c: Rgb, s: GradeSettings['recolor']): Rgb {
  if (!s.enabled) return c;
  const g = recolorGradient(luma(c), s.dark, s.mid, s.light);
  const a = clamp(s.amount, 0, 1);
  return [mix(c[0], g[0], a), mix(c[1], g[1], a), mix(c[2], g[2], a)];
}

/** Vignette multiplier (1 = untouched) at `uv`. */
export function vignetteFactor(
  uv: readonly [number, number],
  intensity: number,
  smoothness: number,
) {
  const px = (uv[0] - 0.5) * 2;
  const py = (uv[1] - 0.5) * 2;
  const d = Math.hypot(px, py) / Math.SQRT2;
  const inner = clamp(1 - smoothness, 0, 0.999);
  return 1 - clamp(intensity, 0, 1) * smoothstep(inner, 1, d);
}

/** UV offset of the red sample (blue gets the negative). */
export function caOffset(
  uv: readonly [number, number],
  amount: number,
  radial: number,
): [number, number] {
  const r = clamp(radial, 0, 1);
  const dx = mix(1, (uv[0] - 0.5) * 2, r);
  const dy = mix(0, (uv[1] - 0.5) * 2, r);
  return [dx * amount, dy * amount];
}

/** The pointwise part of the stage (everything but the CA taps and the LUT) on the CPU. */
export function gradePointwise(c: Rgb, uv: readonly [number, number], s: GradeSettings): Rgb {
  const r = recolor(c, s.recolor);
  const v =
    vignetteFactor(uv, s.vignette.intensity, s.vignette.smoothness) * (1 - clamp(s.blackout, 0, 1));
  return [r[0] * v, r[1] * v, r[2] * v];
}

/** Floats of the built-in uniform block (6 x vec4). */
export const GRADE_UNIFORM_FLOATS = 24;

/**
 * The uniform block. `active` (T419R, decision 0011 #12): the active size of the source; the
 * vignette / CA frame UV spans it and the CA taps are clamped there. Absent = 0 = the whole texture.
 */
export function gradeUniform(
  s: GradeSettings,
  lutLoaded: boolean,
  out = new Float32Array(GRADE_UNIFORM_FLOATS),
  active?: { width: number; height: number },
) {
  out[0] = s.recolor.enabled ? clamp(s.recolor.amount, 0, 1) : 0;
  out[1] = clamp(s.blackout, 0, 1);
  out[2] = clamp(s.vignette.intensity, 0, 1);
  out[3] = clamp(s.vignette.smoothness, 0, 1);
  out[4] = s.ca.amount;
  out[5] = clamp(s.ca.radial, 0, 1);
  out[6] = lutLoaded ? clamp(s.lutStrength, 0, 1) : 0;
  out[7] = 0;
  out.set(s.recolor.dark, 8);
  out.set(s.recolor.mid, 12);
  out.set(s.recolor.light, 16);
  out[20] = active?.width ?? 0;
  out[21] = active?.height ?? 0;
  return out;
}

/** WGSL of the built-in grade pass (fragment `fs`; vertex `vs` from POST_COMMON_WGSL). */
export const GRADE_BUILTIN_BODY_WGSL = /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var lut: texture_3d<f32>;
// [0] recolor amount, blackout, vignette intensity, smoothness; [1] ca amount, radial, lut strength, _
// [2..4] recolor dark / mid / light; [5] xy = active size of src (T419R; 0 = whole texture)
@group(0) @binding(3) var<uniform> u: array<vec4f, 6>;

fn lutLookup(c: vec3f) -> vec3f {
  let n = f32(textureDimensions(lut).x);
  let e = clamp(linearToSrgb(c), vec3f(0.0), vec3f(1.0));
  let t = (e * (n - 1.0) + 0.5) / n;
  return srgbToLinear(textureSampleLevel(lut, samp, t, 0.0).rgb);
}

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let dims = vec2f(textureDimensions(src));
  // frame UV over the active rect (T419R): the vignette / CA centre is the active centre
  let size = select(dims, u[5].xy, u[5].x > 0.0);
  let uv = pos.xy / size;
  let p = (uv - 0.5) * 2.0;
  var c = textureSampleLevel(src, samp, pos.xy / dims, 0.0);
  if (u[1].x != 0.0) {
    let dir = vec2f(mix(1.0, p.x, u[1].y), mix(0.0, p.y, u[1].y)) * u[1].x;
    c = vec4f(
      textureSampleLevel(src, samp, rrActiveUv((uv + dir) * size, size, dims), 0.0).r,
      c.g,
      textureSampleLevel(src, samp, rrActiveUv((uv - dir) * size, size, dims), 0.0).b,
      c.a);
  }
  var rgb = finite3(c.rgb);
  if (u[0].x > 0.0) {
    let l = clamp(luma(rgb), 0.0, 1.0);
    let g = select(
      mix(u[3].rgb, u[4].rgb, (l - 0.5) * 2.0),
      mix(u[2].rgb, u[3].rgb, l * 2.0),
      l < 0.5);
    rgb = mix(rgb, g, u[0].x);
  }
  if (u[1].z > 0.0) { rgb = mix(rgb, lutLookup(rgb), u[1].z); }
  let d = length(p) / 1.41421356;
  let inner = clamp(1.0 - u[0].w, 0.0, 0.999);
  rgb *= (1.0 - u[0].z * smoothstep(inner, 1.0, d)) * (1.0 - u[0].y);
  return vec4f(rgb, 1.0);
}
`;
