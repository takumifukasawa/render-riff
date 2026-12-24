/**
 * G5P4: `post.blocks`: what a post pass can be made of, as data for an agent that has never seen
 * one. The rules themselves live elsewhere (`post-file.ts`, crates/shader-compiler `post.rs`,
 * render-graph `standard/user-post.ts`); post.test.ts compiles the example and checks the numbers.
 */
import { MAX_POST_FILES, RESERVED_POST_SHADERS, type PostFilePoint } from '@render-riff/features';
import { POST_HISTORY_MAX_PASSES, POST_USER_PARAMS } from '@render-riff/render-graph/standard';
import { MAX_CODE_BYTES } from '../../../../shared/ipc-validation';

type PostPointInfo = {
  point: PostFilePoint;
  after: string;
  before: string;
  format: string;
  colorSpace: string;
  doc: string;
};

const FORMAT = 'rgba16float';

const POINTS: PostPointInfo[] = [
  {
    point: 'beforeBloom',
    after: 'the scene and the full pass on the scene',
    before: 'bloom',
    format: FORMAT,
    colorSpace: 'scene-linear HDR',
    doc: 'Values above 1 feed the bloom and the tonemap. Alpha is the mask of the person.',
  },
  {
    point: 'afterTonemap',
    after: 'the tonemap and the full pass after it',
    before: 'the grade',
    format: FORMAT,
    colorSpace: 'display-linear, 0..1 (linear, not sRGB-encoded)',
    doc: 'The built-in grade is applied to the result. Alpha is 1.',
  },
  {
    point: 'final',
    after: 'the grade',
    before: 'FXAA and the sRGB encode',
    format: FORMAT,
    colorSpace: 'display-linear, 0..1 (linear, not sRGB-encoded)',
    doc: 'The last colour change. Alpha is 1.',
  },
];

export const POST_EXAMPLE = `/* rr-post
{"doc": "Horizontal scanlines.",
 "params": {
   "density":  {"type": "float", "default": 240, "min": 1, "max": 2000, "unit": "lines", "doc": "Lines per screen height."},
   "strength": {"type": "float", "default": 0.35, "min": 0, "max": 1, "doc": "0 = off, 1 = full."},
   "tint":     {"type": "vec3", "default": [1, 1, 1], "ui": "color", "doc": "Linear RGB of the bright lines."}}}
*/
vec3 post(vec3 color, vec2 uv, float density, float strength, vec3 tint) {
    float wave = 0.5 + 0.5 * sin(uv.y * density * 6.2831853);
    return color * mix(vec3(1.0), tint * wave, strength);
}
`;

const BLOCKS = {
  points: POINTS,
  shader: {
    signature: 'vec3 post(vec3 color, vec2 uv, <every declared param, in order, by its name>)',
    color: 'the input at this pixel, linear RGB of the insertion point',
    uv: '0..1 over the picture, y down',
    declaration:
      '/* rr-post {"doc", "params": {<name>: {type, default, doc, unit?, min?, max?, ui?}}, "reads"?: ["prev"]} */ at the top; optional (none = no params). doc is required for every param. "ui": "color", only on a vec3: editors show it as a colour; the value stays linear RGB.',
    result:
      'mix(input, post(...), mix), alpha of the input. Each channel is cut to 0..65000: a negative one or NaN is 0, so to keep signed values in prev store them with an offset (v * 0.5 + 0.5). mix is a setting of the pass, do not declare it.',
    uniforms: [
      'vec2 resolution (pixels of the picture)',
      'float time, deltaTime (seconds)',
      'float timelineTime, timelineDeltaTime (seconds)',
    ],
    helpers: [
      'vec4 rrSceneLod(vec2 uv, float lod)',
      'vec4 rrSceneFetch(ivec2 texel)',
      'vec4 rrPrevLod(vec2 uv, float lod)',
      'vec4 rrPrevFetch(ivec2 texel)',
    ],
    example: POST_EXAMPLE,
  },
  inputs: [
    {
      input: 'color',
      doc: 'The picture at the insertion point, at any pixel through rrSceneLod / rrSceneFetch.',
      caveat: 'It has no mip levels: use lod 0. A blur is many reads in one pass.',
    },
    {
      input: 'prev',
      doc: 'The own last output of the pass (rrPrevLod / rrPrevFetch), for trails and feedback.',
      caveat: `Only with "reads": ["prev"], else black. At most ${POST_HISTORY_MAX_PASSES} passes; each costs a full-size texture and one more draw per view. It starts from the input again after a frame in which the pass did not draw (switched off) or a change of the render size.`,
    },
    {
      input: 'depth, normal, velocity, capture, audio, MIDI',
      doc: 'Not available to a post pass.',
      caveat:
        'rrCaptureLod, rrCaptureFetch and rrDepthFetch compile but read empty textures; rrAudio and rrMidi read 0. Bind MIDI or a timeline track to a live param instead.',
    },
  ],
  params: {
    types: ['float', 'int', 'bool', 'vec2', 'vec3', 'vec4'],
    values: 'number, true / false, or an array of 2 to 4 numbers, in `values` of the file',
    range: 'min / max are one number for every component of a vector',
    live: 'post.<name>.<param> (params.list, timeline tracks); a vec4 is four floats <param>_x .. _w',
    settable:
      'params.set and MIDI slots move enabled, mix and the float / int params with both min and max; the others change with post.apply or a timeline track',
    reservedNames: ['mix', 'enabled', 'priority', 'point'],
  },
  limits: {
    passes: MAX_POST_FILES,
    paramFloats: POST_USER_PARAMS,
    historyPasses: POST_HISTORY_MAX_PASSES,
    shaderBytes: MAX_CODE_BYTES,
    reservedShaders: RESERVED_POST_SHADERS.map((n) => `${n}.glsl`),
  },
  constraints: [
    {
      rule: 'order',
      text: 'Within a point: the built-in slot first, then priority, small first; equal priorities by name.',
    },
    {
      rule: 'sampling',
      text: 'texture(), dFdx / dFdy and fwidth are not allowed in post(); use the helpers.',
    },
    {
      rule: 'everywhere',
      text: 'An enabled pass draws in every scene and in both stages: a scene file does not choose passes.',
    },
    {
      rule: 'live',
      text: 'Live values are not saved: a scene switch or restart goes back to the file. post.apply writes the file.',
    },
    {
      rule: 'values',
      text: 'A value the shader does not declare, of another type or outside min / max is an error of the edit.',
    },
  ],
} as const;

export const postBlocks = (): typeof BLOCKS => BLOCKS;
