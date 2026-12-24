/**
 * Editable slots (decision 0030 §2 / §3; X1-4): the default GLSL body of each slot a renderer
 * wraps in its own template (WGSL via naga here, GLSL ES 3.00 in a WebGL 2 player), and the
 * mapping from the app's editable function ids to slot ids (`SLOT_IDS`, `slot:<id>` features).
 * Authored code stays GLSL function bodies (0002); target-specific code lives in the renderer.
 */
import type { SlotId } from './catalogue';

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

/**
 * The text a new material shader starts from (slot `surface`, `materials/<name>.glsl`): the
 * material's values as they are. M2c: also what an unedited file of the former `scene.surface`
 * function holds, comments apart (main/surface-migration.ts compares: keep the code as it is).
 */
export const DEFAULT_SURFACE_GLSL = `// surface(): the look of the meshes whose material (<id>.material.json) names this file, written
// to the G-buffer and lit by the scene's light entities (deferred). s holds the material's values:
// s.albedo = color (linear), s.roughness, s.metallic, s.emissive (emissive x emissiveIntensity,
// linear, may be > 1: glows through bloom); s.normal = the world normal (unit).
// Also visible: vWorldPos, vObjectPos (-0.5..0.5), vNormal, vColor, time, deltaTime, timelineTime, timelineDeltaTime, resolution
// (rrMidi(i) and rrAudio(i) compile but read 0 here). Params of its own: an rr-material comment at the top of the file
// ("ui": "color" on a vec3 param: editors show it as a colour; the value is linear RGB).
// No texture() / derivatives in a slot.
Surface surface(Surface s) {
    return s;
}
`;

/**
 * G2a-2: the text a new custom module file `vfx/<name>.glsl` starts from (slot `vfx.customModule`;
 * an effect's update stack names the file). Header = the module's reads / writes; `module()` runs
 * once per particle per frame, in stack order.
 */
export const DEFAULT_VFX_MODULE_GLSL = `/* rr-module
{
  "doc": "A custom update module: add an acceleration to the velocity.",
  "reads": ["particle.velocity"],
  "writes": ["particle.velocity"]
}
*/
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime) {
    particle.velocity.xyz += vec3(0.0) * deltaTime;
}
`;

/** The default `map(p)` text: a sphere filling the default proxy box. */
export const DEFAULT_SDF_MAP_GLSL = `// map(p): the signed distance (object units) from p to the surface of this SDF object.
// p is in the object's own space: the entity's transform places it, its SDF "Size" is the proxy
// box's half extents (the march only runs inside that box: keep the surface in it). Negative =
// inside. Also visible: time, deltaTime, timelineTime, timelineDeltaTime, resolution, rrParam(i), rrMidi(i), rrAudio(i).
// Optional material: define  Surface surface(Surface s) { ... return s; }  (vWorldPos /
// vObjectPos = the hit point; s.albedo = the SDF colour, s.normal = the gradient normal).
float map(vec3 p) {
    return length(p) - 0.5;
}
`;

/**
 * The slot an app editable function id edits (X1-4 mapping; the ids are `editor/functions/
 * app-functions.ts`'s): fixed ids by table, `vfxModule.<module file>` (G2a-2), `sdf.<map file>`,
 * `material.<shader file>` (M2c) and `post.<shader file>` (G5P7) by pattern. Undefined = not a slot function.
 */
export const FUNCTION_SLOTS: Readonly<Record<string, SlotId>> = {
  'post.grade': 'grade',
  'post.fullpass': 'fullPass',
  'free-particles.acceleration': 'lane.acceleration',
  'field.fieldUpdate': 'fieldUpdate',
};

export function slotOfFunctionId(id: string): SlotId | undefined {
  if (Object.hasOwn(FUNCTION_SLOTS, id)) return FUNCTION_SLOTS[id];
  if (/^vfxModule\.[^./]+$/.test(id)) return 'vfx.customModule';
  if (/^sdf\.[^./]+$/.test(id)) return 'sdf.map';
  if (/^material\.[^./]+$/.test(id)) return 'surface';
  if (/^post\.[^./]+$/.test(id)) return 'post'; // (`post.grade`, `post.fullpass`: the table above)
  return undefined;
}

/** A new post pass shader (`post/<name>.glsl`): the picture as it is. */
export const DEFAULT_POST_GLSL = `// post(): one pass of the post chain, named by a <id>.post.json of this folder. \`color\` is the
// picture so far (linear RGB), \`uv\` is 0..1 from the top left.
vec3 post(vec3 color, vec2 uv) {
    return color;
}
`;
