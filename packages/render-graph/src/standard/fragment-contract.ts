import { resolveTimelineUniforms, type TimelineClock } from '@render-riff/gpu-pass';
import {
  DEFAULT_FULL_PASS_GLSL,
  DEFAULT_GRADE_GLSL,
  DEFAULT_SURFACE_GLSL,
} from '@render-riff/features';

/**
 * The GPU contract of the stage-4 user fragment templates (T401, decision 0011 #8) as the host
 * sees it: bind group 0 (Frame uniform, previous frame, capture RGB / depth, sampler, scene), the
 * library full-screen vertex shader, entry names. Mirrors `fragmentTemplateLayout()` of the
 * shader-compiler WASM (crates/shader-compiler/src/fragment_template.rs); the renderer cannot
 * load the WASM, so a vitest in apps/desktop compares this module against the real layout.
 *
 * Frame uniform (std140, 192 B): resolution vec2 @0, time @8, deltaTime @12, audioPacked
 * vec4[2] @16, midiPacked vec4[4] @48, paramsPacked vec4[4] @112 (`rrAudio(i)`, `rrMidi(i)`,
 * `rrParam(i)` read them), timelineTime @176, timelineDeltaTime @180 (TL09: the main director's
 * seconds; `time` / `dt` without one), rrSceneActive vec2 @184 (T419R2: the active size of
 * `rrSceneTex` in texels, 0 = the whole texture; `rrSceneLod(uv)` maps UV 0..1 into it).
 * Plain data + functions.
 */

export const FRAGMENT_BIND_GROUP = 0;
export const FRAGMENT_FRAME_BINDING = 0;
export const FRAGMENT_PREV_BINDING = 1;
export const FRAGMENT_CAPTURE_BINDING = 2;
export const FRAGMENT_DEPTH_BINDING = 3;
export const FRAGMENT_SAMPLER_BINDING = 4;
export const FRAGMENT_SCENE_BINDING = 5;

export const FRAGMENT_FRAME_BYTES = 192;
export const FRAGMENT_PARAMS = 16;
export const FRAGMENT_MIDI = 16;
export const FRAGMENT_AUDIO = 8;

export const FRAGMENT_VERTEX_ENTRY = 'vs';
export const FRAGMENT_ENTRY = 'main';

/** Fragment ids the compiler utility routes to the templates (`compileOptionsFor`). */
export const GRADE_FRAGMENT = 'grade';
export const FULL_PASS_FRAGMENT = 'fragmentPass';
/** The mesh material templates' `Frame` block (binding 0) lives in this group; group 0 = Camera. */
export const SURFACE_FRAME_GROUP = 1;
/** The built-in material (what `surface()` starts from in `fragmentSurface`, retired in M2c). */
export const SURFACE_DEFAULT_ROUGHNESS = 0.5;
export const SURFACE_DEFAULT_METALLIC = 0;

/**
 * M4A: the textured variants of the material templates (mesh, SDF, SDF + material): this group holds
 * a filtering repeat sampler, the built-in textures (slot `i` at binding `BUILTIN + i`, sampled when bit
 * `1 << i` of the material record's `emissive.w` is set) and the textures the file declares.
 */
export const MATERIAL_TEXTURE_GROUP = 3;
export const MATERIAL_TEXTURE_SAMPLER_BINDING = 0;
export const MATERIAL_BUILTIN_TEXTURE_BINDING = 1;
export const MATERIAL_TEXTURE_SLOTS = ['color', 'normal', 'roughness', 'metallic'] as const;
export const MATERIAL_DECLARED_TEXTURE_BINDING = 5;
export const MATERIAL_MAX_DECLARED_TEXTURES = 4;
/** Location of the mesh's uv (vec2f) from the vertex shader, textured variant only. */
export const MATERIAL_UV_LOCATION = 7;

/** Library full-screen triangle; `vUv` (0,0) top-left, like texture coordinates. */
export const FRAGMENT_VERTEX_WGSL = `struct RrVsOut {
    @builtin(position) position: vec4<f32>,
    @location(0) vUv: vec2<f32>,
}

@vertex
fn vs(@builtin(vertex_index) i: u32) -> RrVsOut {
    let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
    var o: RrVsOut;
    o.position = vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
    o.vUv = vec2<f32>(p.x, 1.0 - p.y);
    return o;
}
`;

export { DEFAULT_FULL_PASS_GLSL, DEFAULT_GRADE_GLSL, DEFAULT_SURFACE_GLSL };

export interface FrameInputs {
  /** 16 normalized MIDI slots (`rrMidi(i)`); absent = zeros. */
  midi?: () => ArrayLike<number>;
  /** 8 audio values (`rrAudio(i)`); absent = zeros. */
  audio?: () => ArrayLike<number>;
}

const FRAME_FLOATS = FRAGMENT_FRAME_BYTES / 4;
const AUDIO_AT = 4;
const MIDI_AT = 12;
const PARAMS_AT = 28;
const TIMELINE_AT = 44;
const SCENE_ACTIVE_AT = 46;

/** Fill `out` (48 floats) with the Frame uniform. Missing / short inputs read as 0. */
export function writeFrameUniform(
  out: Float32Array,
  o: {
    width: number;
    height: number;
    time: number;
    dt: number;
    params: ArrayLike<number>;
    inputs?: FrameInputs;
    /** Main director clock (`timelineTime` / `timelineDeltaTime`); absent = `time` / `dt`. */
    timeline?: TimelineClock | null;
    /** T419R2: active size of the bound `rrSceneTex` (dynamic resolution); absent = whole. */
    sceneActive?: { width: number; height: number } | null;
  },
): Float32Array {
  if (out.length < FRAME_FLOATS) throw new Error('writeFrameUniform: out too small');
  out.fill(0, 0, FRAME_FLOATS);
  out[0] = o.width;
  out[1] = o.height;
  out[2] = o.time;
  out[3] = o.dt;
  const audio = o.inputs?.audio?.();
  if (audio) for (let i = 0; i < FRAGMENT_AUDIO; i++) out[AUDIO_AT + i] = audio[i] ?? 0;
  const midi = o.inputs?.midi?.();
  if (midi) for (let i = 0; i < FRAGMENT_MIDI; i++) out[MIDI_AT + i] = midi[i] ?? 0;
  for (let i = 0; i < FRAGMENT_PARAMS; i++) out[PARAMS_AT + i] = o.params[i] ?? 0;
  const t = resolveTimelineUniforms({ time: o.time, dt: o.dt }, o.timeline);
  out[TIMELINE_AT] = t.timelineTime;
  out[TIMELINE_AT + 1] = t.timelineDeltaTime;
  if (o.sceneActive) {
    out[SCENE_ACTIVE_AT] = o.sceneActive.width;
    out[SCENE_ACTIVE_AT + 1] = o.sceneActive.height;
  }
  return out;
}

export const FRAME_FLOAT_COUNT = FRAME_FLOATS;
