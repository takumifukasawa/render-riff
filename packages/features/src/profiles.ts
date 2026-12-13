/**
 * X1-3 (decision 0030 §3): export targets declare their features. A target's `features` list
 * (plus `limits`) is the only truth: what a feature needs depends on the implementation (a WebGL2
 * player may run particles by transform feedback, without compute), so the catalogue encodes no
 * `needs`. GPU capability words appear only in `unavailable` reason texts.
 *
 * `webgpu` is the editor's renderer (every feature). `webgl2-palegl` and `three` are export /
 * distribution players (F6) and PROVISIONAL: their lists are a first reading (PaleGL: deferred
 * shading, bloom, transform-feedback particles; three.js: forward renderer with shadow maps and
 * an effect composer), to be fixed when F6 writes the players. Nothing reads them yet.
 */
import { FEATURE_IDS, isFeatureId, type FeatureId } from './catalogue';

/** The template family a target wraps the shared GLSL bodies in (0030 §2 "Shaders"). */
export type ShaderTarget = 'wgsl' | 'glsl-es-300' | 'three';

export type TargetProfile = {
  /** `webgpu`, `webgl2-palegl`, `three`. */
  id: string;
  label: string;
  shaderTarget: ShaderTarget;
  features: readonly FeatureId[];
  /** Reason text per feature the target lacks (`needs compute shaders`). */
  unavailable?: Readonly<Record<FeatureId, string>>;
  /** Fields exist only with a consumer (lane capacity, resolution presets; F6). */
  limits?: { maxParticlesPerLane?: number; maxRenderTargetSize?: number };
  /** A first reading, not yet checked against a player (fixed in F6). */
  provisional?: boolean;
};

/** The editor's renderer: lists every feature id (C8; a new feature adds its id here). */
export const WEBGPU_PROFILE: TargetProfile = {
  id: 'webgpu',
  label: 'WebGPU (editor and output)',
  shaderTarget: 'wgsl',
  features: [
    'lighting.deferred',
    'shadows.directional',
    'sdf',
    'post.bloom',
    'post.tonemap',
    'post.grade',
    'post.lut',
    'post.fullPass',
    'vfx.lane',
    'vfx.effect.pointcloud',
    'vfx.effect.voxels',
    'vfx.effect.trails',
    'vfx.effect.pointcloudAvoid',
    'vfx.trails',
    'vfx.fieldCoupling',
    'vfx.freeParticles',
    'field.grid',
    'capture.background',
    'capture.occlusion',
    'slot:surface',
    'slot:sdf.map',
    'slot:grade',
    'slot:fullPass',
    'slot:lane.update',
    'slot:lane.acceleration',
    'slot:fieldUpdate',
    'debug.frameCapture',
    'debug.gpuTimings',
  ],
};

const LANES_NEED_COMPUTE =
  'the lanes run as compute shaders; no transform-feedback template is written yet (provisional)';
const FIELD_NEEDS_COMPUTE = 'needs compute shaders and storage buffers (provisional)';
const NO_CAPTURE = 'an exported player has no live capture';
const EDITOR_ONLY = 'editor-only tool';
const NOT_MAPPED = 'not mapped to the player yet (provisional, fixed in F6)';

/** Reasons shared by both players: VFX, field, capture and debug tools are not exported at first. */
const PLAYER_LACKS: Readonly<Record<FeatureId, string>> = {
  'vfx.lane': LANES_NEED_COMPUTE,
  'vfx.effect.pointcloud': LANES_NEED_COMPUTE,
  'vfx.effect.voxels': LANES_NEED_COMPUTE,
  'vfx.effect.trails': LANES_NEED_COMPUTE,
  'vfx.effect.pointcloudAvoid': LANES_NEED_COMPUTE,
  'vfx.trails': LANES_NEED_COMPUTE,
  'vfx.freeParticles': LANES_NEED_COMPUTE,
  'slot:lane.update': LANES_NEED_COMPUTE,
  'slot:lane.acceleration': LANES_NEED_COMPUTE,
  'vfx.fieldCoupling': FIELD_NEEDS_COMPUTE,
  'field.grid': FIELD_NEEDS_COMPUTE,
  'slot:fieldUpdate': FIELD_NEEDS_COMPUTE,
  'capture.background': NO_CAPTURE,
  'capture.occlusion': NO_CAPTURE,
  'debug.frameCapture': EDITOR_ONLY,
  'debug.gpuTimings': EDITOR_ONLY,
};

/** PROVISIONAL (F6): the owner's WebGL2 engine as an export player (GLSL ES 3.00 templates). */
export const WEBGL2_PALEGL_PROFILE: TargetProfile = {
  id: 'webgl2-palegl',
  label: 'WebGL 2 (PaleGL player)',
  shaderTarget: 'glsl-es-300',
  provisional: true,
  features: [
    'lighting.deferred',
    'post.bloom',
    'post.grade',
    'post.fullPass',
    'slot:surface',
    'slot:grade',
    'slot:fullPass',
  ],
  unavailable: {
    ...PLAYER_LACKS,
    'shadows.directional': NOT_MAPPED,
    sdf: NOT_MAPPED,
    'slot:sdf.map': NOT_MAPPED,
    'post.tonemap': NOT_MAPPED,
    'post.lut': NOT_MAPPED,
  },
};

/** PROVISIONAL (F6): a three.js export player (forward renderer, effect composer). */
export const THREE_PROFILE: TargetProfile = {
  id: 'three',
  label: 'three.js player',
  shaderTarget: 'three',
  provisional: true,
  features: [
    'shadows.directional',
    'post.bloom',
    'post.tonemap',
    'post.grade',
    'post.fullPass',
    'slot:surface',
    'slot:grade',
    'slot:fullPass',
  ],
  unavailable: {
    ...PLAYER_LACKS,
    'lighting.deferred': 'three.js renders forward (lights are still drawn)',
    sdf: NOT_MAPPED,
    'slot:sdf.map': NOT_MAPPED,
    'post.lut': NOT_MAPPED,
  },
};

export const TARGET_PROFILES: readonly TargetProfile[] = [
  WEBGPU_PROFILE,
  WEBGL2_PALEGL_PROFILE,
  THREE_PROFILE,
];

export const targetProfile = (id: string): TargetProfile | undefined =>
  TARGET_PROFILES.find((p) => p.id === id);

/**
 * What is wrong with a profile's declaration (empty = consistent): an unknown feature id, a
 * feature both listed and unavailable, a catalogue feature neither listed nor given a reason.
 */
export function profileProblems(p: TargetProfile): string[] {
  const out: string[] = [];
  const unavailable = p.unavailable ?? {};
  for (const id of [...p.features, ...Object.keys(unavailable)])
    if (!isFeatureId(id)) out.push(`${p.id}: unknown feature id ${id}`);
  for (const id of p.features)
    if (id in unavailable) out.push(`${p.id}: ${id} is both listed and unavailable`);
  for (const id of FEATURE_IDS)
    if (!p.features.includes(id) && !(id in unavailable))
      out.push(`${p.id}: ${id} is neither listed nor unavailable (give a reason)`);
  return out;
}
