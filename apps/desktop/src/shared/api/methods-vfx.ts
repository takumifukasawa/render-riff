/**
 * G1c (plan f4-node-graph P7, decision 0043 #12): the `vfx.*` methods of the external API. An
 * effect is a project file `vfx/<name>.vfx.json`; scene entities run it through a `particles`
 * component (`lane: <name>`), one lane per entity. The output window answers (it owns the lanes):
 * an edit is checked as the lanes load the file (validation + codegen, no GPU), written, and every
 * lane of the effect is rebuilt off the frame path; the answer comes once they run it. Pure TS.
 */
import { OP_COUNT } from './doc-schemas';
import type { ApiMethodSpec } from './protocol';

/** Limits of one `vfx.apply` / `vfx.check` (shape check). */
export const VFX_APPLY_MAX_OPS = 500;
export const VFX_APPLY_MAX_LABEL = 200;
/** How long main waits for `vfx.apply` / `create` (the lanes' pipelines are built async). */
export const VFX_APPLY_TIMEOUT_MS = 20_000;

/** VX3b: how long `vfx.sample` waits for rows before it answers without them. */
export const VFX_SAMPLE_WAIT_MS = 5_000;
/** VX3b: the lane goes back to its normal kernels this long after its last `vfx.sample` answer. */
export const VFX_SAMPLE_EXPIRE_MS = 2_000;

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

export type VfxSampleParams = {
  /** A scene entity id. */
  entity: string;
  /** Spread the rows over the particles alive now (default false: the rows keep their slots). */
  reselect?: boolean;
  /** false: answer at once with what there is (a client that polls). Default true. */
  wait?: boolean;
};

/** JSON has no NaN / Infinity: they come as these strings (null = no value). */
export type VfxSampleNumber = number | 'NaN' | 'Infinity' | '-Infinity';
type Vec3 = [VfxSampleNumber, VfxSampleNumber, VfxSampleNumber];
type Vec4 = [VfxSampleNumber, VfxSampleNumber, VfxSampleNumber, VfxSampleNumber];

/** `@render-riff/vfx` `ProbeRow` as JSON. */
export type VfxSampleRow = {
  slot: number;
  state: 'alive' | 'dead' | 'empty';
  born: number | null;
  position: Vec3;
  velocity: Vec3;
  age: VfxSampleNumber;
  lifetime: VfxSampleNumber;
  color: Vec4;
  size: VfxSampleNumber;
  random: VfxSampleNumber;
  user: Vec4;
  /** One per column; null = no value. */
  values: (VfxSampleNumber | null)[];
};

export type VfxSampleResult = {
  entity: string;
  lane: string;
  /** The effect the lane ran when it was read (a scene edit reaches the lanes a moment later). */
  effect: string;
  /** Rows only with ok; `reason` with unsupported / failed. */
  status: 'ok' | 'waiting' | 'preparing' | 'unsupported' | 'failed';
  reason?: string;
  /** The lane is being simulated now. */
  running: boolean;
  revision: number | null;
  /** The lane step the rows show (null without rows). */
  frame: number | null;
  alive: number | null;
  capacity: number;
  stride: number | null;
  columns: { stage: 'initialize' | 'update'; id: string }[];
  rows: VfxSampleRow[];
};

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
          'set / insert (required); test: the value the path must hold (absent: the path must not exist). Not with remove.',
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
  properties: { ...STEP_RESULT_PROPERTIES, opCount: OP_COUNT },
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

const SAMPLE_NUMBER = {
  anyOf: [{ type: 'number' }, { enum: ['NaN', 'Infinity', '-Infinity'] }],
} as const;
const sampleVec = (n: number, description?: string) => ({
  type: 'array',
  minItems: n,
  maxItems: n,
  items: SAMPLE_NUMBER,
  ...(description ? { description } : {}),
});

const SAMPLE_ROW = {
  type: 'object',
  required: [
    'slot',
    'state',
    'born',
    'position',
    'velocity',
    'age',
    'lifetime',
    'color',
    'size',
    'random',
    'user',
    'values',
  ],
  properties: {
    slot: { type: 'integer', description: 'Index in the particle pool; a row keeps its slot.' },
    state: {
      enum: ['alive', 'dead', 'empty'],
      description:
        'alive; dead = the last values of a particle that is gone, until the next one takes the slot; empty = nothing ran in this slot since the table opened (ignore its numbers).',
    },
    born: {
      type: ['integer', 'null'],
      description:
        'Lane step of the spawn; another value = another particle. null = it spawned before the table opened.',
    },
    position: sampleVec(3, "Metres, in the entity's local space."),
    velocity: sampleVec(3, "Metres per second, in the entity's local space."),
    age: { ...SAMPLE_NUMBER, description: 'Seconds.' },
    lifetime: { ...SAMPLE_NUMBER, description: 'Seconds.' },
    color: sampleVec(4, 'Linear RGBA.'),
    size: SAMPLE_NUMBER,
    random: { ...SAMPLE_NUMBER, description: 'The per-particle random number, 0..1.' },
    user: sampleVec(4, 'particle.user (free for custom modules).'),
    values: {
      type: 'array',
      items: { anyOf: [{ type: 'null' }, ...SAMPLE_NUMBER.anyOf] },
      description:
        'The Value results in the order of columns. null = no value: this particle has not run that stage since the table opened (initialize: it spawned earlier; update: it spawned on the last step). A computed NaN / Infinity is the string "NaN" / "Infinity" / "-Infinity", never null.',
    },
  },
} as const;

const FLOW =
  ' Flow: vfx.blocks (modules, params, rules) -> vfx.create {name} -> scene.apply an entity with a particles component {lane: <name>} -> vfx.check / vfx.apply -> capture.';

export const VFX_API_METHODS: readonly ApiMethodSpec[] = [
  {
    name: 'vfx.list',
    target: 'output',
    traits: { access: 'read' },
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
    traits: { access: 'read' },
    summary:
      'One effect as JSON (the file; a built-in is copied into the project first): {schema, version, id, name, capacity, emitter [1], initialize [...], update [...], render [1]}; a module is {id, module, params?, range?, enabled?} (range: [min, max], a Value only; enabled: false = switched off). status bad = the file does not validate (problems; the lanes keep the last valid version); problems is also filled with status ok when a module file the effect names broke since. lanes = entities running it; canUndo / canRedo = vfx.undo / vfx.redo can move (undoLabel / redoLabel = the label of that step); build = the last rebuild of the lanes in this session {status applied / staged / stored / failed, revision, errors} (absent: none yet); modules = the custom module files (<name>.glsl) the effect names, described as vfx.blocks describes a module (module = the file name); locals = {<module id>: [names]}, the float local.<name> values an initialize / update module can {bind} where it stands (none: left out).' +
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
    traits: { access: 'write', undo: 'none', effects: ['live', 'file'] },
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
    traits: { access: 'write', undo: 'own', effects: ['live', 'file'] },
    summary:
      "Edit an effect with generic ops as ONE undo step: set {path, value} / insert {path, index?, value} / remove {path} / test {path, value?} (changes nothing; the call is refused unless the value at path deep-equals value, or, without value, unless path does not exist: put it first when the ops come from a copy that may be stale). A path starts at the file root (vfx.get shows it); a string segment addresses a module by its id (e.g. ['update', 'drag', 'params', 'k']), a number by index. An op that does not apply is refused (invalid + data.path ['ops', i]). The result is checked at once as the lanes load the file (module catalogue, stack rules, param ranges, codegen): a failure answers {status: failed, stage: validate, errors} and nothing is applied. Else the file is written and every lane running the effect is rebuilt off the frame path (pipelines async; particles are kept when capacity / render kind / strips match); the answer waits for that: status applied (every lane runs it; revision = the newest lane revision), staged (built, not swapped in yet), stored (no entity runs it), failed + stage build (a kernel or pipeline failed: errors with kernel line:col; the file holds the edit, the lanes keep the previous look). warnings = what the edit disconnects outside the file: timeline / MIDI bindings that name a param the effect no longer has (a module removed or renamed), MIDI slots on a param that lost its range (a Value without range), values an entity saved for itself that no longer fit (out of the new range, or the param is gone) and are ignored. While the app runs use vfx.apply, not direct file writes (a file written from outside is picked up too: the lanes are rebuilt the same way).",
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
    traits: { access: 'write', undo: 'own', effects: ['live', 'file'] },
    summary:
      "Undo the newest step of an effect's history (vfx.apply edits and changes of the file from outside, this session; one history per effect, shared with the editor's VFX panel, so it may be another client's edit: vfx.get undoLabel names it). Written and rebuilt like an apply, same answer without opCount. A step whose result does not validate now (e.g. a module file it names broke since) answers {status: failed, stage: validate, errors} and the history stays. Nothing to undo: refused with invalid (vfx.get canUndo).",
    params: NAME_ONLY,
    result: STEP_RESULT,
    timeoutMs: VFX_APPLY_TIMEOUT_MS,
  },
  {
    name: 'vfx.redo',
    target: 'output',
    traits: { access: 'write', undo: 'own', effects: ['live', 'file'] },
    summary:
      'Redo the newest undone step of an effect (vfx.get redoLabel); a new vfx.apply clears the redo steps. Same answers as vfx.undo; nothing to redo: refused with invalid (vfx.get canRedo).',
    params: NAME_ONLY,
    result: STEP_RESULT,
    timeoutMs: VFX_APPLY_TIMEOUT_MS,
  },
  {
    name: 'vfx.check',
    target: 'output',
    traits: { access: 'read' },
    summary:
      'Dry run of vfx.apply {name, ops}: the same check (op paths, module catalogue, stack rules, param ranges, codegen) on a copy. Never writes the file and never touches a running lane or the output. Returns {ok, errors, warnings} (warnings as in vfx.apply: the bindings and entity values the edit would disconnect).',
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
    name: 'vfx.sample',
    target: 'output',
    traits: { access: 'read' },
    summary: `Read up to 32 particles of one entity's effect as numbers, with the results of its Value modules (local.<id>): to check an expression or see why particles behave as they do. Reads only: scene, effect file, history and params stay as they are. effect = the effect that was read. rows = particles on fixed slots (0, stride, 2 x stride, ...); columns = the enabled Value modules {stage, id}, their results in values. status: ok = rows (as of lane step frame, refreshed 4 times a second); waiting = no rows yet, see running; preparing = the lane is still switching to the kernels that write the rows, call again; unsupported = the effect uses too many storage buffers to be read (reason), it runs on; failed = those kernels did not build (reason), the lane runs on without them. running false = the simulation of this entity stands still, so no (newer) rows come: its Throttle is 0 (raise vfx.<entity id>.throttle with params.set) or the output draws no frames. Row state: alive, dead (the last values of a particle that is gone), empty (nothing ran in this slot since the table opened). In values null = no value (that particle has not run the stage since the table opened: call again within 2 s for newer particles); NaN and Infinity come as the strings "NaN", "Infinity", "-Infinity". The first call opens the table and waits for its first rows, at most ${VFX_SAMPLE_WAIT_MS / 1000} s, then answers with the status it has; the table closes by itself ${VFX_SAMPLE_EXPIRE_MS / 1000} s after the last call for the entity. wait: false answers at once (for polling). An unknown entity, one without a particles component or one whose particles are switched off is refused with invalid; Stage 3 closed with disabled (data.reason stage3Closed).`,
    params: {
      type: 'object',
      required: ['entity'],
      properties: {
        entity: {
          type: 'string',
          minLength: 1,
          description: 'Id of a scene entity with a particles component (vfx.list lanes).',
        },
        reselect: {
          type: 'boolean',
          description:
            'true: spread the rows over the particles alive now (stride = alive / 32) instead of keeping the slots of the open table. Use it when most rows are dead or empty.',
        },
        wait: {
          type: 'boolean',
          description:
            'Default true: wait for the first rows. false: answer at once, with status preparing / waiting and no rows until they are there.',
        },
      },
      additionalProperties: false,
    },
    result: {
      type: 'object',
      required: [
        'entity',
        'lane',
        'effect',
        'status',
        'running',
        'revision',
        'frame',
        'alive',
        'capacity',
        'stride',
        'columns',
        'rows',
      ],
      properties: {
        entity: { type: 'string' },
        lane: { type: 'string', description: 'The lane the entity runs (its id).' },
        effect: {
          type: 'string',
          description:
            'The effect the answer was read from: right after the entity was given another effect it can still be the one before.',
        },
        status: { enum: ['ok', 'waiting', 'preparing', 'unsupported', 'failed'] },
        reason: { type: 'string', description: 'With unsupported / failed.' },
        running: { type: 'boolean', description: 'The lane is being simulated now.' },
        revision: {
          type: ['integer', 'null'],
          description:
            'Lane revision the columns belong to (opening the table is one too); null = none yet.',
        },
        frame: { type: ['integer', 'null'], description: 'Lane step the rows show.' },
        alive: { type: ['integer', 'null'], description: 'Particles alive; null = not known yet.' },
        capacity: { type: 'integer' },
        stride: { type: ['integer', 'null'], description: 'Slots between two rows.' },
        columns: {
          type: 'array',
          items: {
            type: 'object',
            required: ['stage', 'id'],
            properties: { stage: { enum: ['initialize', 'update'] }, id: { type: 'string' } },
          },
        },
        rows: { type: 'array', maxItems: 32, items: SAMPLE_ROW },
      },
    },
  },
  {
    name: 'vfx.blocks',
    target: 'output',
    traits: { access: 'read' },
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
