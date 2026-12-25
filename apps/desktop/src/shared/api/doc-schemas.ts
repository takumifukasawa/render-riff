/**
 * M2d: what the methods over a project folder of JSON documents share (`post.*`, `material.*`;
 * handlers: renderer/src/api/output/folder-docs.ts, shader-docs.ts): the schemas and result types
 * of ops, undo steps and params. Pure.
 */
export const DOC_APPLY_MAX_OPS = 200;
export const DOC_APPLY_MAX_LABEL = 200;
/** How long an edit's answer waits for the output to run it. */
export const DOC_SETTLE_WAIT_MS = 8_000;
export const DOC_APPLY_TIMEOUT_MS = 20_000;

/** A param as the shader declares it (`params` of `get`). */
export type ShaderApiParam = {
  name: string;
  type: 'float' | 'int' | 'bool' | 'vec2' | 'vec3' | 'vec4';
  default: number | boolean | readonly number[];
  doc: string;
  unit?: string;
  min?: number;
  max?: number;
  /** A vec3 that is a colour: linear RGB. */
  ui?: 'color';
};

export type DocBuildInfo = {
  status: 'applied' | 'staged' | 'stored' | 'failed';
  revision: number | null;
  errors: string[];
};
export type DocStepResult = DocBuildInfo & { stage?: 'validate' | 'build'; warnings: string[] };
export type DocApplyResult = DocStepResult & { opCount: number };
export type DocCheckResult = { ok: boolean; errors: string[]; warnings: string[] };
/** What `get` says about the steps of a document. */
export type DocStepsInfo = {
  canUndo: boolean;
  canRedo: boolean;
  undoLabel?: string;
  redoLabel?: string;
  build?: DocBuildInfo;
};

export const STRINGS = { type: 'array', items: { type: 'string' } } as const;

export const DOC_OPS = {
  type: 'array',
  minItems: 1,
  maxItems: DOC_APPLY_MAX_OPS,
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

export const OP_COUNT = {
  type: 'integer',
  description:
    'Ops that changed something (a set to the value already there does not count; 0 = no undo step).',
} as const;

export const DOC_LABEL = {
  type: 'string',
  minLength: 1,
  maxLength: DOC_APPLY_MAX_LABEL,
  description: 'The undo step name.',
} as const;

export const STEP_PROPERTIES = {
  status: { enum: ['applied', 'staged', 'stored', 'failed'] },
  stage: { enum: ['validate', 'build'] },
  revision: { type: ['integer', 'null'], description: "Of the shader's live pipeline." },
  errors: STRINGS,
  warnings: STRINGS,
} as const;
export const STEP_REQUIRED = ['status', 'revision', 'errors', 'warnings'] as const;
export const STEP_RESULT = {
  type: 'object',
  required: STEP_REQUIRED,
  properties: STEP_PROPERTIES,
} as const;
export const CHECK_RESULT = {
  type: 'object',
  required: ['ok', 'errors', 'warnings'],
  properties: { ok: { type: 'boolean' }, errors: STRINGS, warnings: STRINGS },
} as const;

/** The step part of a `get` result. */
export const STEPS_INFO_PROPERTIES = {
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
} as const;
