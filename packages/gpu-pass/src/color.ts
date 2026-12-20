/**
 * Colour space contract (decision 0011 #9, #11; T405): the scene target is scene-linear Rec.709
 * in `rgba16float`. Every pass that writes it outputs LINEAR values; one final `encode` pass
 * writes sRGB for the canvas.
 *
 * Colour params declare their space. The existing colour constants and params (clear colours,
 * the M2 cube, overlay / gizmo line colours, field debug heat map, particle tints) were authored
 * by eye on an sRGB canvas: they are sRGB and are linearised at upload (CPU: `srgbToLinear`,
 * `srgbColorToLinear`) or in the shader (WGSL: `SRGB_WGSL`). Capture RGB is linearised at
 * sampling by the `rgba8unorm-srgb` view (CaptureTextures.rgb). Weights and intensities
 * (alpha, gain, additive weight, lighting factors) are not colours and stay as they are.
 *
 * Transfer functions: IEC 61966-2-1 (the piecewise sRGB curve, not a 2.2 gamma).
 */

/** Format of the graph's `scene` target (and later the bloom chain). */
export const SCENE_COLOR_FORMAT: GPUTextureFormat = 'rgba16float';

/** sRGB-encoded [0,1] -> linear (the EOTF). */
export function srgbToLinear(v: number): number {
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

/** Linear -> sRGB-encoded (the inverse EOTF / "OETF" as used by displays). Not clamped. */
export function linearToSrgb(v: number): number {
  return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** An sRGB-authored colour (e.g. a GPUColor clear value) in linear; alpha unchanged. */
export function srgbColorToLinear(c: Rgba): Rgba {
  return { r: srgbToLinear(c.r), g: srgbToLinear(c.g), b: srgbToLinear(c.b), a: c.a };
}

/** Same as `srgbColorToLinear` for `[r, g, b, a]`. */
export function srgbRgbaToLinear(
  c: readonly [number, number, number, number],
): [number, number, number, number] {
  return [srgbToLinear(c[0]), srgbToLinear(c[1]), srgbToLinear(c[2]), c[3]];
}

/**
 * WGSL: `srgbToLinear(vec3f)` for sRGB-authored constants in shaders, `linearToSrgb(vec3f)` for
 * the encode pass. Paste once per module. Inputs outside [0,1] follow the curve's formula
 * (negative values: the linear segment); callers clamp where they need to.
 */
export const SRGB_WGSL = /* wgsl */ `
fn srgbToLinear(c: vec3f) -> vec3f {
  let lo = c / 12.92;
  let hi = pow((max(c, vec3f(0.04045)) + 0.055) / 1.055, vec3f(2.4));
  return select(hi, lo, c <= vec3f(0.04045));
}
fn linearToSrgb(c: vec3f) -> vec3f {
  let lo = c * 12.92;
  let hi = 1.055 * pow(max(c, vec3f(0.0031308)), vec3f(1.0 / 2.4)) - 0.055;
  return select(hi, lo, c <= vec3f(0.0031308));
}
`;
