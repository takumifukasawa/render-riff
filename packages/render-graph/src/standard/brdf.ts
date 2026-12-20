/**
 * PBR-lite BRDF (T414, decision 0011 #19, decision 0012): CPU reference + the WGSL the deferred
 * lighting pass pastes, kept side by side so tests and GPU share one definition.
 *
 * Provenance: ported from PaleGL (same author; MIT here, decision 0012), the lighting model of
 * its `deferred-shading-fragment.glsl`: normalised Lambert diffuse + Cook-Torrance specular with
 * GGX D, Smith-Schlick G, Schlick F, f0 = mix(0.04, albedo, metallic), diffuse = albedo x
 * (1 - metallic). PaleGL's lighting cites tutorial write-ups of the textbook formulas (zenn
 * mebiusbox, hanecci, kaneta1992, matcha-choco010, opengl-tutorial: formulas only, no code);
 * its structure (incident light -> reflected light direct / indirect terms) follows the three.js
 * shader chunks (MIT, THIRD_PARTY_NOTICES.md). Two fixes on the port (decision 0012):
 * - Smith k: PaleGL used k = a^2 / 2 with a = roughness^2 (= roughness^4 / 2). Here the
 *   Schlick-GGX k for punctual lights, k = (roughness + 1)^2 / 8 (B. Karis, "Real Shading in
 *   Unreal Engine 4", SIGGRAPH 2013 course notes; ref: https://blog.selfshadow.com/publications/s2013-shading-course/karis/s2013_pbs_epic_notes_v2.pdf).
 * - no legacy `x PI` on punctual irradiance (three.js' old convention): a light's colour x
 *   intensity is the irradiance E at normal incidence, so a white Lambert surface facing a light
 *   of intensity PI shows 1.
 * GGX: B. Walter et al., "Microfacet Models for Refraction through Rough Surfaces", EGSR 2007
 *   (ref: https://www.cs.cornell.edu/~srm/publications/EGSR07-btdf.pdf).
 * Schlick: C. Schlick, "An Inexpensive BRDF Model for Physically-based Rendering", CGF 1994
 *   (ref: https://doi.org/10.1111/1467-8659.1330233).
 * Point light falloff: inverse square with Karis' window (same 2013 notes, ref above).
 * The tutorial write-ups named above are PaleGL's own citations for the same textbook formulas;
 * the formulas here are checked against the papers listed (their URLs are the refs).
 * Plain functions.
 */

export type Vec3 = readonly [number, number, number];

export const BRDF_PI = Math.PI;
/** Roughness floor (a perfectly smooth GGX lobe is a delta: no punctual highlight). */
export const MIN_ROUGHNESS = 0.045;
/** Dielectric reflectance at normal incidence. */
export const DIELECTRIC_F0 = 0.04;

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const saturate = (x: number) => Math.min(1, Math.max(0, x));
const norm = (a: Vec3): [number, number, number] => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** GGX / Trowbridge-Reitz normal distribution, a = roughness^2. */
export function dGgx(a: number, nh: number): number {
  const a2 = a * a;
  const d = nh * nh * (a2 - 1) + 1;
  return a2 / Math.max(BRDF_PI * d * d, 1e-12);
}

/** Smith-Schlick visibility term G (not divided by 4 NL NV), k = (roughness + 1)^2 / 8. */
export function gSmithSchlick(roughness: number, nv: number, nl: number): number {
  const k = ((roughness + 1) * (roughness + 1)) / 8;
  const g1 = (x: number) => x / (x * (1 - k) + k);
  return g1(nv) * g1(nl);
}

/** Schlick Fresnel per channel. */
export function fSchlick(f0: Vec3, vh: number): [number, number, number] {
  const w = Math.pow(1 - saturate(vh), 5);
  return [f0[0] + (1 - f0[0]) * w, f0[1] + (1 - f0[1]) * w, f0[2] + (1 - f0[2]) * w];
}

export interface Material {
  /** Linear base colour. */
  albedo: Vec3;
  roughness: number;
  metallic: number;
}

export interface DirectLight {
  /** Unit vector from the surface TO the light. */
  l: Vec3;
  /** Irradiance at normal incidence (linear colour x intensity, after falloff). */
  e: Vec3;
}

/** Outgoing radiance of one direct light: (diffuse BRDF + specular BRDF) x E x NL. */
export function directRadiance(
  m: Material,
  nIn: Vec3,
  vIn: Vec3,
  light: DirectLight,
): [number, number, number] {
  const n = norm(nIn);
  const v = norm(vIn);
  const l = norm(light.l);
  const nl = saturate(dot(n, l));
  if (nl <= 0) return [0, 0, 0];
  const nv = Math.max(saturate(dot(n, v)), 1e-4);
  const h = norm([l[0] + v[0], l[1] + v[1], l[2] + v[2]]);
  const nh = saturate(dot(n, h));
  const vh = saturate(dot(v, h));
  const r = Math.max(MIN_ROUGHNESS, saturate(m.roughness));
  const a = r * r;
  const metal = saturate(m.metallic);
  const f0: Vec3 = [
    mix(DIELECTRIC_F0, m.albedo[0], metal),
    mix(DIELECTRIC_F0, m.albedo[1], metal),
    mix(DIELECTRIC_F0, m.albedo[2], metal),
  ];
  const f = fSchlick(f0, vh);
  const spec = (dGgx(a, nh) * gSmithSchlick(r, nv, nl)) / (4 * nl * nv);
  const out: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const diffuse = (m.albedo[i]! * (1 - metal)) / BRDF_PI;
    out[i] = (diffuse + f[i]! * spec) * light.e[i]! * nl;
  }
  return out;
}

/** Karis' point-light falloff: 1 / max(d^2, 0.0001) x saturate(1 - (d / range)^4)^2; range 0 = none. */
export function pointFalloff(d: number, range: number): number {
  const inv = 1 / Math.max(d * d, 1e-4);
  if (range <= 0) return inv;
  const w = saturate(1 - Math.pow(d / range, 4));
  return inv * w * w;
}

/**
 * WGSL of the same model. `brdfDirect(albedo, roughness, metallic, n, v, l, e)` returns the
 * radiance of one light; `brdfF0` / `brdfDiffuse` are what an ambient provider needs.
 */
export const BRDF_WGSL = /* wgsl */ `
const BRDF_PI: f32 = 3.14159265359;
const BRDF_MIN_ROUGHNESS: f32 = ${MIN_ROUGHNESS};
const BRDF_DIELECTRIC_F0: f32 = ${DIELECTRIC_F0};

fn brdfDGgx(a: f32, nh: f32) -> f32 {
  let a2 = a * a;
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / max(BRDF_PI * d * d, 1e-12);
}
fn brdfGSmithSchlick(roughness: f32, nv: f32, nl: f32) -> f32 {
  let k = (roughness + 1.0) * (roughness + 1.0) / 8.0;
  return (nv / (nv * (1.0 - k) + k)) * (nl / (nl * (1.0 - k) + k));
}
fn brdfFSchlick(f0: vec3f, vh: f32) -> vec3f {
  return f0 + (vec3f(1.0) - f0) * pow(1.0 - clamp(vh, 0.0, 1.0), 5.0);
}
fn brdfF0(albedo: vec3f, metallic: f32) -> vec3f {
  return mix(vec3f(BRDF_DIELECTRIC_F0), albedo, clamp(metallic, 0.0, 1.0));
}
fn brdfDiffuse(albedo: vec3f, metallic: f32) -> vec3f {
  return albedo * (1.0 - clamp(metallic, 0.0, 1.0));
}
fn brdfDirect(albedo: vec3f, roughness: f32, metallic: f32, nIn: vec3f, vIn: vec3f, lIn: vec3f, e: vec3f) -> vec3f {
  let n = normalize(nIn);
  let v = normalize(vIn);
  let l = normalize(lIn);
  let nl = clamp(dot(n, l), 0.0, 1.0);
  if (nl <= 0.0) { return vec3f(0.0); }
  let nv = max(clamp(dot(n, v), 0.0, 1.0), 1e-4);
  let h = normalize(l + v);
  let nh = clamp(dot(n, h), 0.0, 1.0);
  let vh = clamp(dot(v, h), 0.0, 1.0);
  let r = max(BRDF_MIN_ROUGHNESS, clamp(roughness, 0.0, 1.0));
  let f = brdfFSchlick(brdfF0(albedo, metallic), vh);
  let spec = brdfDGgx(r * r, nh) * brdfGSmithSchlick(r, nv, nl) / (4.0 * nl * nv);
  return (brdfDiffuse(albedo, metallic) / BRDF_PI + f * spec) * e * nl;
}
fn brdfPointFalloff(d: f32, range: f32) -> f32 {
  let inv = 1.0 / max(d * d, 1e-4);
  if (range <= 0.0) { return inv; }
  let w = clamp(1.0 - pow(d / range, 4.0), 0.0, 1.0);
  return inv * w * w;
}
`;
