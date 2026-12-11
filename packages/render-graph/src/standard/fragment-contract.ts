import { resolveTimelineUniforms, type TimelineClock } from '@render-riff/gpu-pass';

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
 * seconds; `time` / `dt` without one). Plain data + functions.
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
/** T414: the scene meshes' `surface()` slot (template `fragmentSurface`). */
export const SURFACE_FRAGMENT = 'surface';
/** The surface template's `Frame` block (binding 0) lives in this group; group 0 = Camera. */
export const SURFACE_FRAME_GROUP = 1;
/** Material defaults before `surface()` runs (built-in WGSL and the template agree). */
export const SURFACE_DEFAULT_ROUGHNESS = 0.5;
export const SURFACE_DEFAULT_METALLIC = 0;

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

/** Default text of the `grade` slot (identity). */
export const DEFAULT_GRADE_GLSL = `// grade(): display-linear [0, 1] in and out, after the tonemap and the built-in grade.
// color = the pixel, uv = 0..1 (0,0 top-left). rrParam(0..3) = grade.user0..3 params,
// rrMidi(i), rrAudio(i), time, resolution; rrSceneLod / rrPrevLod / rrCaptureLod(uv, 0.0) and
// rrSceneFetch(ivec2) for neighbours (texture() and derivatives are not allowed in a slot).
vec3 grade(vec3 color, vec2 uv) {
    return color;
}
`;

/** Default text of the full fragment pass (passes the scene through). */
export const DEFAULT_FULL_PASS_GLSL = `// Whole fragment shader (VEDA / KodeLife style), run as a full-screen pass.
// In: vUv (0..1, (0,0) top-left), resolution, time, deltaTime, timelineTime, timelineDeltaTime
// (main director seconds; = time / deltaTime without one), rrParam(0..7), rrMidi(0..15),
// rrAudio(0..7), rrSceneLod(uv, 0.0) (the pass input), rrPrevLod(uv, 0.0) (this pass's output
// last frame), rrCaptureLod(uv, 0.0), rrDepthFetch(ivec2). Out: outColor (linear, may be > 1).
// Turn it on with the fullpass.enabled param; fullpass.mode picks before bloom (scene) or after
// the tonemap (post).
void main() {
    outColor = vec4(rrSceneLod(vUv, 0.0).rgb, 1.0);
}
`;

/** Default text of the `surface()` slot (identity: the mesh colour, roughness 0.5, metallic 0). */
export const DEFAULT_SURFACE_GLSL = `// surface(): the material of every scene mesh, written to the G-buffer and lit by the
// scene's light entities (deferred). s.albedo = the mesh colour (linear), s.roughness = 0.5,
// s.metallic = 0, s.emissive = 0 (linear, may be > 1: glows through bloom), s.normal = the world
// normal (unit). Also visible: vWorldPos, vObjectPos (-0.5..0.5 on the cube), vNormal, vColor,
// time, deltaTime, timelineTime, timelineDeltaTime, resolution, rrMidi(i), rrAudio(i); rrParam(i)
// reads 0 for now.
// No texture() / derivatives in a slot.
Surface surface(Surface s) {
    return s;
}
`;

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
  return out;
}

export const FRAME_FLOAT_COUNT = FRAME_FLOATS;
