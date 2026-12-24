/**
 * G5P4 (plan post-passes.md §7, decisions 0043 #12 / 0046): the `post.*` methods of the external
 * API, the shape of `vfx.*`. A post pass is a project file `post/<name>.post.json` naming a GLSL
 * file of the same folder; the output window answers (it runs the passes). Values during a show go
 * through `params.set`, the GLSL through its file (function `post.<shader name>`). Pure TS.
 */
import type { ApiMethodSpec } from './protocol';

export const POST_APPLY_MAX_OPS = 200;
export const POST_APPLY_MAX_LABEL = 200;
/** How long an edit's answer waits for the output to run it. */
export const POST_SETTLE_WAIT_MS = 8_000;
export const POST_APPLY_TIMEOUT_MS = 20_000;

/** A param as the shader declares it (`post.get` `params`). */
export type PostApiParam = {
  name: string;
  type: 'float' | 'int' | 'bool' | 'vec2' | 'vec3' | 'vec4';
  default: number | boolean | readonly number[];
  doc: string;
  unit?: string;
  min?: number;
  max?: number;
};

type PostEntryState = {
  /** ok: the file is valid; bad: it is not (`problems`). */
  status: 'ok' | 'bad';
  /** The output draws it now. */
  running: boolean;
  /** Over the limit of files: not used. */
  waiting?: true;
};

export type PostListEntry = PostEntryState & {
  name: string;
  shader?: string;
  point?: string;
  priority?: number;
  /** The file's; the live one is `post.<name>.enabled` (params.list). */
  enabled?: boolean;
  problems?: string[];
};
export type PostListResult = { snapshot: number; passes: PostListEntry[] };

export type PostBuildInfo = {
  status: 'applied' | 'staged' | 'stored' | 'failed';
  revision: number | null;
  errors: string[];
};

export type PostGetResult = PostEntryState & {
  name: string;
  pass?: unknown;
  problems: string[];
  /** The declaration of the shader that runs (null: it never compiled). */
  params: PostApiParam[] | null;
  reads: string[];
  /** The live params by id (`post.<name>.mix`), as params.list / params.set name them. */
  live: Record<string, unknown>;
  revision: number | null;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel?: string;
  redoLabel?: string;
  build?: PostBuildInfo;
};

export type PostStepResult = PostBuildInfo & { stage?: 'validate' | 'build'; warnings: string[] };
export type PostApplyResult = PostStepResult & { opCount: number };
export type PostCreateResult = PostStepResult & { name: string; pass: unknown };
export type PostCheckResult = { ok: boolean; errors: string[]; warnings: string[] };

const NAME = {
  type: 'string',
  minLength: 1,
  description: 'Pass name = file post/<name>.post.json ([A-Za-z0-9_-], at most 64).',
} as const;
const NAME_ONLY = {
  type: 'object',
  required: ['name'],
  properties: { name: NAME },
  additionalProperties: false,
} as const;
const STRINGS = { type: 'array', items: { type: 'string' } } as const;
const POINT = { enum: ['beforeBloom', 'afterTonemap', 'final'] } as const;

const OPS = {
  type: 'array',
  minItems: 1,
  maxItems: POST_APPLY_MAX_OPS,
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

const STEP_PROPERTIES = {
  status: { enum: ['applied', 'staged', 'stored', 'failed'] },
  stage: { enum: ['validate', 'build'] },
  revision: { type: ['integer', 'null'], description: "Of the shader's live pipeline." },
  errors: STRINGS,
  warnings: STRINGS,
} as const;
const STEP_REQUIRED = ['status', 'revision', 'errors', 'warnings'] as const;
const STEP_RESULT = {
  type: 'object',
  required: STEP_REQUIRED,
  properties: STEP_PROPERTIES,
} as const;

const FLOW =
  ' Flow: post.blocks (points, shader contract, limits) -> post.create {name, point, glsl} -> params.set {id: "post.<name>.enabled", value: true} to try it, post.apply to keep it -> capture.';
const CONFLICT =
  ' A file that changed on disk during the call is never written over: refused with busy + data.reason conflict (read post.get, repeat).';

export const POST_API_METHODS: readonly ApiMethodSpec[] = [
  {
    name: 'post.list',
    target: 'output',
    traits: { access: 'read' },
    summary:
      'The post passes of the project (post/<name>.post.json): name, status (ok / bad with problems), shader, point, priority and enabled of the file, running = drawn now (the live param post.<name>.enabled decides), waiting = over the limit of 16 files, not used. snapshot grows with every change of a file seen.' +
      FLOW,
    params: { type: 'object', properties: {}, additionalProperties: false },
    result: {
      type: 'object',
      required: ['snapshot', 'passes'],
      properties: {
        snapshot: { type: 'integer' },
        passes: {
          type: 'array',
          items: {
            type: 'object',
            required: ['name', 'status', 'running'],
            properties: {
              name: { type: 'string' },
              status: { enum: ['ok', 'bad'] },
              running: { type: 'boolean' },
              waiting: { type: 'boolean' },
              shader: { type: 'string' },
              point: POINT,
              priority: { type: 'number' },
              enabled: { type: 'boolean' },
              problems: STRINGS,
            },
          },
        },
      },
    },
  },
  {
    name: 'post.get',
    target: 'output',
    traits: { access: 'read' },
    summary:
      "One post pass. pass = the file as JSON: {version, id, shader, point, priority?, enabled?, mix?, values?} (absent: priority 0, enabled true, mix 1, a param without a value has its declared default). params = what its shader declares {name, type, default, doc, unit?, min?, max?} (null: the shader never compiled); reads = ['prev'] when it reads its own last output. live = its live params by id (post.<name>.enabled, .mix, .<param>): params.set changes enabled, mix and the float / int params with both min and max at once, without the file (the others change with post.apply); a scene switch or restart puts them back to the file's values. status bad = the file is not valid (problems; the output keeps the last valid version); problems is also filled with status ok (a shader that does not compile, a value it does not take). canUndo / canRedo / undoLabel / redoLabel = the steps post.undo / post.redo would move; build = the outcome of the last edit in this session (absent: none).",
    params: NAME_ONLY,
    result: {
      type: 'object',
      required: [
        'name',
        'status',
        'running',
        'problems',
        'params',
        'reads',
        'live',
        'revision',
        'canUndo',
        'canRedo',
      ],
      properties: {
        name: { type: 'string' },
        status: { enum: ['ok', 'bad'] },
        running: { type: 'boolean' },
        waiting: { type: 'boolean' },
        pass: { type: 'object' },
        problems: STRINGS,
        params: { type: ['array', 'null'], items: { type: 'object' } },
        reads: STRINGS,
        live: { type: 'object' },
        revision: { type: ['integer', 'null'] },
        canUndo: { type: 'boolean' },
        canRedo: { type: 'boolean' },
        undoLabel: { type: 'string' },
        redoLabel: { type: 'string' },
        build: {
          type: 'object',
          required: ['status', 'revision', 'errors'],
          properties: {
            status: STEP_PROPERTIES.status,
            revision: STEP_PROPERTIES.revision,
            errors: STRINGS,
          },
        },
      },
    },
  },
  {
    name: 'post.create',
    target: 'output',
    traits: { access: 'write', undo: 'none', effects: ['live', 'file'] },
    summary:
      'Create post/<name>.post.json; an existing file is refused (invalid), never written over. Not undoable. glsl = the text of its shader, written to post/<shader> (default <name>.glsl; must not exist yet); without glsl the shader file must exist (one GLSL file can serve several passes). The pass is created with enabled false, so the picture stays as it is; enabled: true shows it at once. The shader is compiled and the values are checked against its declaration first: an error is refused with invalid + data.problems and nothing is written. Returns {name, pass, status, revision, errors, warnings} as post.apply.' +
      FLOW,
    params: {
      type: 'object',
      required: ['name', 'point'],
      properties: {
        name: NAME,
        point: { ...POINT, description: 'Where in the post chain (post.blocks points).' },
        shader: {
          type: 'string',
          description: 'GLSL file name in post/, <name>.glsl (default: the pass name).',
        },
        glsl: { type: 'string', minLength: 1, description: 'Text of a new shader file.' },
        priority: { type: 'number', description: 'Order within the point, small first (0).' },
        enabled: { type: 'boolean', description: 'Default false.' },
        mix: { type: 'number', minimum: 0, maximum: 1, description: 'Default 1.' },
        values: { type: 'object', description: 'Param name -> number, boolean or [numbers].' },
      },
      additionalProperties: false,
    },
    result: {
      type: 'object',
      required: ['name', 'pass', ...STEP_REQUIRED],
      properties: { name: { type: 'string' }, pass: { type: 'object' }, ...STEP_PROPERTIES },
    },
    timeoutMs: POST_APPLY_TIMEOUT_MS,
  },
  {
    name: 'post.apply',
    target: 'output',
    traits: { access: 'write', undo: 'own', effects: ['live', 'file'] },
    summary:
      "Edit a post pass file with generic ops as ONE undo step: set {path, value} / insert {path, index?, value} / remove {path} / test {path, value?} (changes nothing; the call is refused unless the value at path deep-equals value, or, without value, unless path does not exist: put it first when the ops come from a copy that may be stale). A path starts at the file root, e.g. ['values', 'strength'], ['point'], ['enabled'] (set the whole ['values'] when the file has none). An op that does not apply is refused (invalid + data.path ['ops', i]). The result is checked (file rules, the shader compiles, values fit its declaration): a new error answers {status: failed, stage: validate, errors} and nothing is written; an error the file had before is a warning. Else the file is written and the answer waits for the output: applied (it has the edit; an enabled pass draws it), staged (not taken in yet: the output draws no frames), stored (over the limit of files, not used), failed + stage build (the file holds the edit, the shader or the pass fails: errors). A changed key also sets its live param; the others keep their live value. To move values during a show use params.set (no file write, no undo step). The GLSL is edited in its file (post/<shader>; written from outside it is compiled at once, diagnostics.get shows its errors)." +
      CONFLICT,
    params: {
      type: 'object',
      required: ['name', 'ops'],
      properties: {
        name: NAME,
        ops: OPS,
        label: {
          type: 'string',
          minLength: 1,
          maxLength: POST_APPLY_MAX_LABEL,
          description: 'The undo step name.',
        },
      },
      additionalProperties: false,
    },
    result: {
      type: 'object',
      required: [...STEP_REQUIRED, 'opCount'],
      properties: { ...STEP_PROPERTIES, opCount: { type: 'integer' } },
    },
    timeoutMs: POST_APPLY_TIMEOUT_MS,
  },
  {
    name: 'post.undo',
    target: 'output',
    traits: { access: 'write', undo: 'own', effects: ['live', 'file'] },
    summary:
      "Undo the newest step of a pass's history (post.apply edits and changes of the file from outside, this session; undoLabel of post.get names it). Checked, written and answered like post.apply, without opCount. Nothing to undo: refused with invalid." +
      CONFLICT,
    params: NAME_ONLY,
    result: STEP_RESULT,
    timeoutMs: POST_APPLY_TIMEOUT_MS,
  },
  {
    name: 'post.redo',
    target: 'output',
    traits: { access: 'write', undo: 'own', effects: ['live', 'file'] },
    summary:
      'Redo the newest undone step of a pass (redoLabel of post.get); a new post.apply clears the redo steps. Same answers as post.undo.' +
      CONFLICT,
    params: NAME_ONLY,
    result: STEP_RESULT,
    timeoutMs: POST_APPLY_TIMEOUT_MS,
  },
  {
    name: 'post.check',
    target: 'output',
    traits: { access: 'read' },
    summary:
      'Dry run of post.apply {name, ops}: the same checks (op paths, file rules, the shader compiles, values fit its declaration) on a copy. Writes no file and changes nothing in the output. Returns {ok, errors, warnings}.',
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
    name: 'post.blocks',
    target: 'output',
    traits: { access: 'read' },
    summary:
      'What a post pass can be made of: points = the insertion points in chain order {point, after, before, format, colorSpace, doc}; shader = the GLSL contract (signature, declaration comment, helpers, uniforms, an example); inputs = what a pass can read, with the caveats; params = the param types and rules; limits; constraints = {rule, text}.',
    params: { type: 'object', properties: {}, additionalProperties: false },
    result: {
      type: 'object',
      required: ['points', 'shader', 'inputs', 'params', 'limits', 'constraints'],
      properties: {
        points: { type: 'array', items: { type: 'object' } },
        shader: { type: 'object' },
        inputs: { type: 'array', items: { type: 'object' } },
        params: { type: 'object' },
        limits: { type: 'object' },
        constraints: { type: 'array', items: { type: 'object' } },
      },
    },
  },
];
