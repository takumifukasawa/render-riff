/**
 * M2d (plan f4-materials.md D6): the `material.*` methods of the external API, the shape of
 * `post.*`. A material is a project file `materials/<name>.material.json`, optionally naming a GLSL
 * file of the same folder; the output window answers (it draws the meshes). Which mesh uses it is
 * the scene's (`scene.apply`). Pure TS.
 */
import {
  CHECK_RESULT,
  DOC_APPLY_TIMEOUT_MS,
  DOC_LABEL,
  DOC_OPS,
  OP_COUNT,
  STEP_PROPERTIES,
  STEP_REQUIRED,
  STEP_RESULT,
  STEPS_INFO_PROPERTIES,
  STRINGS,
  type DocStepResult,
  type DocStepsInfo,
  type ShaderApiParam,
} from './doc-schemas';
import type { ApiMethodSpec } from './protocol';

/** `material.get` names at most this many meshes. */
export const MATERIAL_MAX_MESHES = 100;

type MaterialEntryState = {
  name: string;
  /** ok: the file is valid; bad: it is not (`problems`). */
  status: 'ok' | 'bad';
  /** What the output has of it. */
  state: 'unused' | 'pending' | 'waiting' | 'failed' | 'ready';
  /** Meshes of the open scene that use it. */
  meshCount: number;
  /** SDF objects of the open scene that name it (M4S). */
  sdfCount: number;
};

export type MaterialListEntry = MaterialEntryState & { shader?: string; problems?: string[] };
export type MaterialListResult = { snapshot: number; materials: MaterialListEntry[] };

export type MaterialGetResult = MaterialEntryState &
  DocStepsInfo & {
    /** The file (absent: not valid). */
    material?: unknown;
    /** What a mesh without values of its own is drawn with, by param name. */
    values?: Record<string, unknown>;
    problems: string[];
    /** The params its shader declares ([]: no shader; null: it does not compile). */
    params: ShaderApiParam[] | null;
    /** The textures its shader declares (absent: none, or the shader does not compile). */
    textures?: { name: string; doc: string; colorSpace: 'srgb' | 'linear' }[];
    /** At most `MATERIAL_MAX_MESHES` of the `meshCount`. */
    meshes: { id: string; name: string }[];
    /** At most `MATERIAL_MAX_MESHES` of the `sdfCount`. */
    sdfs: { id: string; name: string }[];
    revision: number | null;
  };

export type MaterialCreateResult = DocStepResult & { name: string; material: unknown };

const NAME = {
  type: 'string',
  minLength: 1,
  description:
    'Material name = file materials/<name>.material.json ([A-Za-z0-9_-], at most 64). "default" is the material of every mesh that names none.',
} as const;
const NAME_ONLY = {
  type: 'object',
  required: ['name'],
  properties: { name: NAME },
  additionalProperties: false,
} as const;
const ENTITY_LIST = {
  type: 'array',
  items: {
    type: 'object',
    required: ['id', 'name'],
    properties: { id: { type: 'string' }, name: { type: 'string' } },
  },
} as const;
const STATE = { enum: ['unused', 'pending', 'waiting', 'failed', 'ready'] } as const;

const FLOW =
  ' Flow: material.create {name, glsl, values} -> scene.apply {ops: [{op: "set", id: "<entity>", path: ["components", "<id of its mesh component, see scene.get>", "data", "material"], value: "<name>"}]} -> capture -> material.apply {ops: [{op: "set", path: ["values", "<param>"], value: ...}]}.';
const ENTITY_VALUES =
  ' One mesh can differ from its material: its own data.params {"<param>": value} (roughness, metallic, emissive, emissiveIntensity, uvScale and the declared params) and data.color [r, g, b] win over the file; set data.params as a whole when the mesh has none.' +
  ' An SDF object (component type sdf) takes a material the same way: data.material, data.params, data.color. Differences: without data.material it has none (never "default") and is drawn with its colour and the surface() of its map file; a material with a GLSL file replaces that surface(), one with values only gives it the start values; the first material set takes a data.color off that is still the default.';
/** In the description of `material.create`; material.test.ts compiles it. */
export const MATERIAL_EXAMPLE =
  '/* rr-material {"params": {"width": {"type": "float", "default": 0.1, "min": 0.001, "unit": "m", "doc": "Stripe width."}}} */ Surface surface(Surface s, float width) { s.albedo *= step(0.5, fract(vWorldPos.y / width)); return s; }';
const GLSL =
  ' The GLSL file defines Surface surface(Surface s, <every declared param, in order, by its type and name>) and returns s. struct Surface {vec3 albedo; float roughness; float metallic; vec3 emissive; vec3 normal;}: s arrives with the built-in values of the mesh (albedo = its color, linear; emissive = its emissive x emissiveIntensity), normal = unit world normal, with the normal texture applied (vNormal: without). Readable: vec3 vWorldPos, vObjectPos (-0.5..0.5 in the mesh; on an SDF object the p of its map), vNormal, vColor (the color of the mesh, linear); float time, deltaTime, timelineTime, timelineDeltaTime (seconds); vec2 resolution. rrMidi(i) and rrAudio(i) compile but read 0 here: let a MIDI slot (a float / int with min and max), a timeline or a script drive a declared param instead. vec2 vUv = the uv of the mesh x uvScale (v goes down). Not allowed: texture(), dFdx / dFdy, fwidth; an image is read with vec4 tex_<name>(vec2 uv), texLod_<name>(vec2 uv, float lod) or texTri_<name>(vec3 p, vec3 n) (projected from three sides) after declaring it beside params: "textures": {"<name>": {"doc": "...", "colorSpace": "srgb" | "linear"}} (default linear, at most 4). Params are declared in an optional comment at the top: /* rr-material {"doc": "...", "params": {"<name>": {"type": "float" | "int" | "bool" | "vec2" | "vec3" | "vec4", "default": ..., "doc": "...", "unit"?, "min"?, "max"?, "ui"?}}} */ (doc is required for each; "ui": "color", only on a vec3: editors show it as a colour, the value stays linear RGB; at most 16 floats together; color, roughness, metallic, emissive, emissiveIntensity and uvScale are built in: do not declare them). Example: ' +
  MATERIAL_EXAMPLE;
const VALUES =
  ' values: color [r, g, b] (sRGB 0..1), roughness and metallic (0..1), emissive [r, g, b] (linear, >= 0, may be above 1), emissiveIntensity (0..10, default 1, multiplies emissive), uvScale [u, v] (default [1, 1], how often the textures repeat) and the params the shader declares.';
const TEXTURES =
  ' textures: {"<slot>": "<file>"}, files of the project folder textures/ (<name>.png, .jpg, .jpeg or .webp, at most 64 MB; larger than 4096 pixels: drawn smaller; put them there yourself, a replaced file is read again). Slots without any GLSL: color (sRGB, times the color value), roughness (its G channel, times the value), metallic (its B channel, times the value; one glTF image can be both), normal (tangent space, linear, +Y / green = up as in glTF and OpenGL; no strength value; a DirectX map needs its green inverted); the others are the textures the shader declares. At most 32 images are loaded at once. An image that is missing or cannot be read is a warning: the last good one, or none, is drawn. On an SDF object the built-in ones are projected from three sides; an image is one object unit wide (divided by uvScale) and starts at its origin.';
/** In the description of `material.get`: the live params (host/material-live.ts). */
const LIVE =
  " Live params: every value also exists as material.<name>.<param> (params.list with namespace material.<name>; a vec4 as four floats <param>_x .. <param>_w) while the output has the material. A live write moves every mesh and SDF object without a value of its own at once and does not change the file. Who can write it: params.set, a MIDI slot and the iPhone remote only those with midi: true (roughness, metallic, emissiveIntensity and each float / int param with both min and max), a timeline param track all of them; change the others with material.apply. values here is always the file's: while a knob or a track moves a value, params.list has what is drawn. A scene switch or restart goes back to the file's values.";
const CONFLICT =
  ' A file that changed on disk during the call is never written over: refused with busy + data.reason conflict (read material.get, repeat).';

export const MATERIAL_API_METHODS: readonly ApiMethodSpec[] = [
  {
    name: 'material.list',
    target: 'output',
    traits: { access: 'read' },
    summary:
      'The materials of the project, for meshes and SDF objects (materials/<name>.material.json): name, status (ok / bad with problems), shader (its GLSL file, absent: the built-in look), meshCount / sdfCount = meshes / SDF objects of the open scene that use it, state = what the output has of it: ready (drawn), pending (being read or compiled), failed (what uses it keeps its last good version, or the built-in look), unused (nothing in the open scene uses it), waiting (over the 16 materials a scene can name). snapshot grows with every change of a file seen.' +
      FLOW,
    params: { type: 'object', properties: {}, additionalProperties: false },
    result: {
      type: 'object',
      required: ['snapshot', 'materials'],
      properties: {
        snapshot: { type: 'integer' },
        materials: {
          type: 'array',
          items: {
            type: 'object',
            required: ['name', 'status', 'state', 'meshCount', 'sdfCount'],
            properties: {
              name: { type: 'string' },
              status: { enum: ['ok', 'bad'] },
              state: STATE,
              meshCount: { type: 'integer' },
              sdfCount: { type: 'integer' },
              shader: { type: 'string' },
              problems: STRINGS,
            },
          },
        },
      },
    },
  },
  {
    name: 'material.get',
    target: 'output',
    traits: { access: 'read' },
    summary:
      'One material. material = the file as JSON: {version, id, shader?, textures?, values?}. params = what its shader declares {name, type, default, doc, unit?, min?, max?, ui?} (ui "color": a vec3 that is a colour, linear RGB) ([]: no shader or no params; null: the shader does not compile); textures = the images it declares {name, doc, colorSpace} (absent: none). values = every value a mesh without its own gets: the built-in color, roughness, metallic, emissive, emissiveIntensity, uvScale and the declared params (declared default < the file).' +
      LIVE +
      ENTITY_VALUES +
      ' meshes = the meshes of the open scene that use it {id, name} (at most 100; meshCount = all), for default also those that name no material; sdfs / sdfCount = the SDF objects that name it. status, state: see material.list. problems = what is wrong with the file, its shader or a value (also with status ok). canUndo / canRedo / undoLabel / redoLabel = the steps material.undo / material.redo would move; build = the outcome of the last edit in this session (absent: none).',
    params: NAME_ONLY,
    result: {
      type: 'object',
      required: [
        'name',
        'status',
        'state',
        'problems',
        'params',
        'meshCount',
        'meshes',
        'sdfCount',
        'sdfs',
        'revision',
        'canUndo',
        'canRedo',
      ],
      properties: {
        name: { type: 'string' },
        status: { enum: ['ok', 'bad'] },
        state: STATE,
        material: { type: 'object' },
        values: { type: 'object' },
        problems: STRINGS,
        params: { type: ['array', 'null'], items: { type: 'object' } },
        textures: { type: 'array', items: { type: 'object' } },
        meshCount: { type: 'integer' },
        meshes: ENTITY_LIST,
        sdfCount: { type: 'integer' },
        sdfs: ENTITY_LIST,
        revision: { type: ['integer', 'null'] },
        ...STEPS_INFO_PROPERTIES,
      },
    },
  },
  {
    name: 'material.create',
    target: 'output',
    traits: { access: 'write', undo: 'none', effects: ['live', 'file'] },
    summary:
      'Create materials/<name>.material.json; an existing file is refused (invalid), never written over. Not undoable. The picture changes only when a mesh or SDF object already uses the name ("default": every mesh that names no material). glsl = the text of its shader, written to materials/<shader> (default <name>.glsl; must not exist yet); shader without glsl names an existing file (one GLSL file can serve several materials); neither: the built-in look with values.' +
      GLSL +
      VALUES +
      TEXTURES +
      ' The shader is compiled and the values and texture names are checked against its declaration first: an error is refused with invalid + data.problems (GLSL errors as materials/<file>:<line>:<column>) and nothing is written. Returns {name, material, status, revision, errors, warnings} as material.apply (stored: no mesh uses it yet).' +
      FLOW +
      ENTITY_VALUES,
    params: {
      type: 'object',
      required: ['name'],
      properties: {
        name: NAME,
        shader: { type: 'string', description: 'GLSL file name in materials/, <name>.glsl.' },
        glsl: { type: 'string', minLength: 1, description: 'Text of a new shader file.' },
        values: { type: 'object', description: 'Param name -> number, boolean or [numbers].' },
        textures: {
          type: 'object',
          description: 'Slot or declared texture -> file name in textures/.',
        },
      },
      additionalProperties: false,
    },
    result: {
      type: 'object',
      required: ['name', 'material', ...STEP_REQUIRED],
      properties: { name: { type: 'string' }, material: { type: 'object' }, ...STEP_PROPERTIES },
    },
    timeoutMs: DOC_APPLY_TIMEOUT_MS,
  },
  {
    name: 'material.apply',
    target: 'output',
    traits: { access: 'write', undo: 'own', effects: ['live', 'file'] },
    summary:
      "Edit a material file, for every mesh and SDF object that uses it, with generic ops as ONE undo step: set {path, value} / insert {path, index?, value} / remove {path} / test {path, value?} (changes nothing; the call is refused unless the value at path deep-equals value, or, without value, unless path does not exist: put it first when the ops come from a copy that may be stale). A path starts at the file root: ['values', 'roughness'], ['shader'], ['textures', 'color'] (set the whole ['values'] / ['textures'] when the file has none; removing a value gives the default back)." +
      VALUES +
      TEXTURES +
      " An op that does not apply is refused (invalid + data.path ['ops', i]). The result is checked (file rules, the shader compiles, values fit its declaration): a new error answers {status: failed, stage: validate, errors} and nothing is written; an error the file had before is a warning. Else the file is written and the answer waits for the output: applied (the meshes are drawn with it), stored (no mesh of the open scene uses it, or over the limit), staged (not taken in yet: the output draws no frames), failed + stage build (the file holds the edit, the shader fails: errors). The GLSL is edited in its file (materials/<shader>; written from outside it is compiled at once; try a text first with material.check {glsl})." +
      CONFLICT,
    params: {
      type: 'object',
      required: ['name', 'ops'],
      properties: { name: NAME, ops: DOC_OPS, label: DOC_LABEL },
      additionalProperties: false,
    },
    result: {
      type: 'object',
      required: [...STEP_REQUIRED, 'opCount'],
      properties: { ...STEP_PROPERTIES, opCount: OP_COUNT },
    },
    timeoutMs: DOC_APPLY_TIMEOUT_MS,
  },
  {
    name: 'material.undo',
    target: 'output',
    traits: { access: 'write', undo: 'own', effects: ['live', 'file'] },
    summary:
      "Undo the newest step of a material's history (material.apply edits and changes of the file from outside, this session; undoLabel of material.get names it). Checked, written and answered like material.apply, without opCount. Nothing to undo: refused with invalid." +
      CONFLICT,
    params: NAME_ONLY,
    result: STEP_RESULT,
    timeoutMs: DOC_APPLY_TIMEOUT_MS,
  },
  {
    name: 'material.redo',
    target: 'output',
    traits: { access: 'write', undo: 'own', effects: ['live', 'file'] },
    summary:
      'Redo the newest undone step of a material (redoLabel of material.get); a new material.apply clears the redo steps. Same answers as material.undo.' +
      CONFLICT,
    params: NAME_ONLY,
    result: STEP_RESULT,
    timeoutMs: DOC_APPLY_TIMEOUT_MS,
  },
  {
    name: 'material.check',
    target: 'output',
    traits: { access: 'read' },
    summary:
      'Dry run on a copy, with the checks of material.apply (op paths, file rules, the shader compiles, values fit its declaration): ops as there, and / or (one is needed) glsl = a text to compile in place of its shader file. Writes no file and changes nothing in the output. Returns {ok, errors, warnings}; a GLSL error is materials/<file>:<line>:<column>: message.',
    params: {
      type: 'object',
      required: ['name'],
      properties: {
        name: NAME,
        ops: DOC_OPS,
        glsl: { type: 'string', minLength: 1, description: 'Text of its shader to try.' },
      },
      additionalProperties: false,
    },
    result: CHECK_RESULT,
  },
];
