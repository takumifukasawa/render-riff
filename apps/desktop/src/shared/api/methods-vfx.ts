/**
 * G1c (plan f4-node-graph P7, decision 0043 #12): the `vfx.*` methods of the external API. An
 * effect is a project file `vfx/<name>.vfx.json`; scene entities run it through a `particles`
 * component (`lane: <name>`), one lane per entity. The output window answers (it owns the lanes):
 * an edit is checked as the lanes load the file (validation + codegen, no GPU), written, and every
 * lane of the effect is rebuilt off the frame path; the answer comes once they run it. Pure TS.
 */
import type { ApiMethodSpec } from './protocol';

/** Limits of one `vfx.apply` / `vfx.check` (shape check). */
export const VFX_APPLY_MAX_OPS = 500;
export const VFX_APPLY_MAX_LABEL = 200;
/** How long main waits for `vfx.apply` / `create` (the lanes' pipelines are built async). */
export const VFX_APPLY_TIMEOUT_MS = 20_000;

/**
 * One generic document op (doc-ops: set / insert / remove, test = a precondition; a string segment
 * is a module id).
 */
export type VfxApiOp =
  | { op: 'set'; path: (string | number)[]; value: unknown }
  | { op: 'insert'; path: (string | number)[]; index?: number; value: unknown }
  | { op: 'remove'; path: (string | number)[] }
  | { op: 'test'; path: (string | number)[]; value?: unknown };

export type VfxListEntry = {
  name: string;
  /** ok: the file validates; bad: it does not (`problems`); builtin: no project copy yet. */
  status: 'ok' | 'bad' | 'builtin';
  /** The scene entities running it now (their lane ids). */
  lanes: string[];
  problems?: string[];
};

export type VfxListResult = { snapshot: number; effects: VfxListEntry[] };

/**
 * G3-1a: a module as `vfx.blocks` describes it (`@render-riff/vfx` `VfxModuleInfo`, restated here
 * because the shared API types are read by tools that do not build the vfx package).
 */
export type VfxApiModuleInfo = {
  module: string;
  stage: 'emitter' | 'initialize' | 'update' | 'render';
  doc: string;
  reads: readonly string[];
  writes: readonly string[];
  inputs: { name: string; type: string; optional: boolean }[];
  outputs: { name: string; type: string }[];
  params: {
    name: string;
    type: 'float' | 'int' | 'bool' | 'enum';
    doc: string;
    unit?: string;
    default: number | boolean | string;
    min?: number;
    max?: number;
    options?: readonly string[];
    codegen?: true;
    color?: { name: string; channel: 'r' | 'g' | 'b' };
  }[];
  positionSource?: true;
  kills?: true;
  rejects?: true;
};

/** G3-1a: the last rebuild of an effect's lanes in this session (`vfx.get` `build`). */
export type VfxBuildInfo = {
  status: 'applied' | 'staged' | 'stored' | 'failed';
  revision: number | null;
  errors: string[];
};

export type VfxGetResult = {
  name: string;
  status: 'ok' | 'bad';
  effect?: unknown;
  /** The file's problems (also with status ok: a module file it names broke since). */
  problems: string[];
  lanes: string[];
  canUndo: boolean;
  canRedo: boolean;
  /** The label of the step vfx.undo / vfx.redo would move. */
  undoLabel?: string;
  redoLabel?: string;
  /** Absent: no rebuild by an edit or a file change in this session yet. */
  build?: VfxBuildInfo;
  /** The custom module files (`<name>.glsl`) the effect names, described as vfx.blocks does. */
  modules: VfxApiModuleInfo[];
  /**
   * VX1: module id -> the float `local.<name>`s (names only) an initialize / update module can read
   * where it stands (`{bind: "local.<name>"}`). A module that can read none is left out.
   */
  locals?: Record<string, string[]>;
};

export type VfxLaneResult =
  | { lane: string; revision: number; status: 'applied' | 'staged' | 'stale' }
  | { lane: string; revision: number; status: 'failed'; errors: string[] };

export type VfxApplyApiResult = {
  status: 'applied' | 'staged' | 'stored' | 'failed';
  stage?: 'validate' | 'build';
  revision: number | null;
  lanes: VfxLaneResult[];
  errors: string[];
  warnings: string[];
  opCount: number;
};

/** `vfx.undo` / `vfx.redo`: an apply's answer without `opCount`. */
export type VfxStepApiResult = Omit<VfxApplyApiResult, 'opCount'>;

export type VfxCheckResult = { ok: boolean; errors: string[]; warnings: string[] };

const NAME = {
  type: 'string',
  minLength: 1,
  description: 'Effect name = file vfx/<name>.vfx.json.',
} as const;

const OPS = {
  type: 'array',
  minItems: 1,
  maxItems: VFX_APPLY_MAX_OPS,
  items: {
    type: 'object',
    required: ['op', 'path'],
    properties: {
      op: { enum: ['set', 'insert', 'remove', 'test'] },
      path: { type: 'array', minItems: 1, items: { type: ['string', 'integer'] } },
      index: { type: 'integer', minimum: 0, description: 'insert only (default: append).' },
      value: {
        description:
          'set / insert; test: the value the path must hold (absent: the path must not exist).',
      },
    },
    additionalProperties: false,
  },
} as const;

const LANES = { type: 'array', items: { type: 'string' } } as const;
const STRINGS = { type: 'array', items: { type: 'string' } } as const;

const STEP_RESULT_PROPERTIES = {
  status: { enum: ['applied', 'staged', 'stored', 'failed'] },
  stage: { enum: ['validate', 'build'] },
  revision: { type: ['integer', 'null'] },
  lanes: {
    type: 'array',
    items: {
      type: 'object',
      required: ['lane', 'revision', 'status'],
      properties: {
        lane: { type: 'string' },
        revision: { type: 'integer' },
        status: { enum: ['applied', 'staged', 'stale', 'failed'] },
        errors: STRINGS,
      },
    },
  },
  errors: STRINGS,
  warnings: STRINGS,
} as const;

const APPLY_RESULT = {
  type: 'object',
  required: ['status', 'revision', 'lanes', 'errors', 'warnings', 'opCount'],
  properties: { ...STEP_RESULT_PROPERTIES, opCount: { type: 'integer' } },
} as const;

const STEP_RESULT = {
  type: 'object',
  required: ['status', 'revision', 'lanes', 'errors', 'warnings'],
  properties: STEP_RESULT_PROPERTIES,
} as const;

const NAME_ONLY = {
  type: 'object',
  required: ['name'],
  properties: { name: NAME },
  additionalProperties: false,
} as const;

const FLOW =
  ' Flow: vfx.blocks (modules, params, rules) -> vfx.create {name} -> scene.apply an entity with a particles component {lane: <name>} -> vfx.check / vfx.apply -> capture.';

export const VFX_API_METHODS: readonly ApiMethodSpec[] = [
  {
    name: 'vfx.list',
    target: 'output',
    summary:
      'The project effects (vfx/<name>.vfx.json) and the built-ins not copied into the project yet: name, status (ok / bad with problems / builtin), lanes = the scene entities running it now (a particles component {lane: <name>}). snapshot grows with every change of an effect document or file.',
    params: { type: 'object', properties: {}, additionalProperties: false },
    result: {
      type: 'object',
      required: ['snapshot', 'effects'],
      properties: {
        snapshot: { type: 'integer' },
        effects: {
          type: 'array',
          items: {
            type: 'object',
            required: ['name', 'status', 'lanes'],
            properties: {
              name: { type: 'string' },
              status: { enum: ['ok', 'bad', 'builtin'] },
              lanes: LANES,
              problems: STRINGS,
            },
          },
        },
      },
    },
  },
  {
    name: 'vfx.get',
    target: 'output',
    summary:
      'One effect as JSON (the file; a built-in is copied into the project first): {schema, version, id, name, capacity, emitter [1], initialize [...], update [...], render [1]}; a module is {id, module, params?}. status bad = the file does not validate (problems; the lanes keep the last valid version); problems is also filled with status ok when a module file the effect names broke since. lanes = entities running it; canUndo / canRedo = vfx.undo / vfx.redo can move (undoLabel / redoLabel = the label of that step); build = the last rebuild of the lanes in this session {status applied / staged / stored / failed, revision, errors} (absent: none yet); modules = the custom module files (<name>.glsl) the effect names, described as vfx.blocks describes a module (module = the file name); locals = {<module id>: [names]}, the float local.<name> values an initialize / update module can {bind} where it stands (none: left out).' +
      FLOW,
    params: {
      type: 'object',
      required: ['name'],
      properties: { name: NAME },
      additionalProperties: false,
    },
    result: {
      type: 'object',
      required: ['name', 'status', 'problems', 'lanes', 'canUndo', 'canRedo', 'modules'],
      properties: {
        name: { type: 'string' },
        status: { enum: ['ok', 'bad'] },
        effect: { type: 'object' },
        problems: STRINGS,
        lanes: LANES,
        canUndo: { type: 'boolean' },
        canRedo: { type: 'boolean' },
        undoLabel: { type: 'string' },
        redoLabel: { type: 'string' },
        build: {
          type: 'object',
          required: ['status', 'revision', 'errors'],
          properties: {
            status: { enum: ['applied', 'staged', 'stored', 'failed'] },
            revision: { type: ['integer', 'null'] },
            errors: STRINGS,
          },
        },
        modules: { type: 'array', items: { type: 'object' } },
        locals: { type: 'object', additionalProperties: STRINGS },
      },
    },
  },
  {
    name: 'vfx.create',
    target: 'output',
    summary:
      'Create vfx/<name>.vfx.json (name: [A-Za-z][A-Za-z0-9_]{0,31}; an existing effect or a built-in id is refused with invalid) as a copy of `from` (default pointcloud): a project effect (vfx.list; its module files are shared, not copied) or a built-in (vfx.blocks lists them). Not undoable. Returns {name, effect}. It draws once a scene entity has a particles component {lane: <name>} (scene.apply) and the capture feeds its spawn source.' +
      FLOW,
    params: {
      type: 'object',
      required: ['name'],
      properties: {
        name: NAME,
        from: { type: 'string', minLength: 1, description: 'A project effect or a built-in.' },
      },
      additionalProperties: false,
    },
    result: {
      type: 'object',
      required: ['name', 'effect'],
      properties: { name: { type: 'string' }, effect: { type: 'object' } },
    },
    timeoutMs: VFX_APPLY_TIMEOUT_MS,
  },
  {
    name: 'vfx.apply',
    target: 'output',
    summary:
      "Edit an effect with generic ops as ONE undo step: set {path, value} / insert {path, index?, value} / remove {path} / test {path, value?} (changes nothing; the call is refused unless the value at path deep-equals value, or, without value, unless path does not exist: put it first when the ops come from a copy that may be stale). A path starts at the file root (vfx.get shows it); a string segment addresses a module by its id (e.g. ['update', 'drag', 'params', 'k']), a number by index. An op that does not apply is refused (invalid + data.path ['ops', i]). The result is checked at once as the lanes load the file (module catalogue, stack rules, param ranges, codegen): a failure answers {status: failed, stage: validate, errors} and nothing is applied. Else the file is written and every lane running the effect is rebuilt off the frame path (pipelines async; particles are kept when capacity / render kind / strips match); the answer waits for that: status applied (every lane runs it; revision = the newest lane revision), staged (built, not swapped in yet), stored (no entity runs it), failed + stage build (a kernel or pipeline failed: errors with kernel line:col; the file holds the edit, the lanes keep the previous look). warnings = timeline / MIDI bindings that name a param the effect no longer has (a module removed or renamed). While the app runs use vfx.apply, not direct file writes (a file written from outside is picked up too: the lanes are rebuilt the same way).",
    params: {
      type: 'object',
      required: ['name', 'ops'],
      properties: {
        name: NAME,
        ops: OPS,
        label: {
          type: 'string',
          minLength: 1,
          maxLength: VFX_APPLY_MAX_LABEL,
          description: 'The undo step name.',
        },
      },
      additionalProperties: false,
    },
    result: APPLY_RESULT,
    timeoutMs: VFX_APPLY_TIMEOUT_MS,
  },
  {
    name: 'vfx.undo',
    target: 'output',
    summary:
      "Undo the newest step of an effect's history (vfx.apply edits and changes of the file from outside, this session; one history per effect, shared with the editor's VFX panel, so it may be another client's edit: vfx.get undoLabel names it). Written and rebuilt like an apply, same answer without opCount. A step whose result does not validate now (e.g. a module file it names broke since) answers {status: failed, stage: validate, errors} and the history stays. Nothing to undo: refused with invalid (vfx.get canUndo).",
    params: NAME_ONLY,
    result: STEP_RESULT,
    timeoutMs: VFX_APPLY_TIMEOUT_MS,
  },
  {
    name: 'vfx.redo',
    target: 'output',
    summary:
      'Redo the newest undone step of an effect (vfx.get redoLabel); a new vfx.apply clears the redo steps. Same answers as vfx.undo; nothing to redo: refused with invalid (vfx.get canRedo).',
    params: NAME_ONLY,
    result: STEP_RESULT,
    timeoutMs: VFX_APPLY_TIMEOUT_MS,
  },
  {
    name: 'vfx.check',
    target: 'output',
    summary:
      'Dry run of vfx.apply {name, ops}: the same check (op paths, module catalogue, stack rules, param ranges, codegen) on a copy. Never writes the file and never touches a running lane or the output. Returns {ok, errors, warnings} (warnings: bindings the edit would leave dangling).',
    params: {
      type: 'object',
      required: ['name', 'ops'],
      properties: { name: NAME, ops: OPS },
      additionalProperties: false,
    },
    result: {
      type: 'object',
      required: ['ok', 'errors', 'warnings'],
      properties: { ok: { type: 'boolean' }, errors: STRINGS, warnings: STRINGS },
    },
  },
  {
    name: 'vfx.blocks',
    target: 'output',
    summary:
      'The module catalogue for effect files: per module its stage (emitter / initialize / update / render), doc, the particle attributes it reads / writes, local inputs / outputs, params (type, doc, unit, default, min / max, enum options; codegen = baked into the kernels), positionSource / kills / rejects; the particle attributes; limits (param slots, capacity); constraints = the stack rules as {rule, text}; builtins = the effects vfx.create can copy.',
    params: { type: 'object', properties: {}, additionalProperties: false },
    result: {
      type: 'object',
      required: ['modules', 'attributes', 'constraints', 'limits'],
      properties: {
        schema: { type: 'object' },
        stages: STRINGS,
        attributes: STRINGS,
        modules: { type: 'array', items: { type: 'object' } },
        limits: { type: 'object' },
        constraints: { type: 'array', items: { type: 'object' } },
        builtins: STRINGS,
      },
    },
  },
];
