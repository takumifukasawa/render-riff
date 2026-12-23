/**
 * The params methods of the external API (F5-8, plan f5-iphone-control "MCP / API"): the live
 * params the output reads (the host post's sets, the stage-3 view's while it is open, the trigger /
 * panic sets), the same lookup as the iPhone remote and MIDI. Answered by the output window
 * (renderer/src/api/output/params.ts).
 *
 * - `params.list {bindable?, namespace?}`: id, type, range / options, the shown value, `bindable`
 *   (`midi: true`: what MIDI, the iPhone remote and `params.set` may write) and `held` (the TL mark:
 *   a timeline track holds the param, the shown value is the track's and `base` is under it).
 * - `params.set {id, value | normalized}`: only `bindable` params; written as `'live'` (like the
 *   HUD: a held param keeps the track's value, the write lands in `base`, a `liveOverride` track is
 *   not paused). A trigger (bool) fires through the same poll as MIDI / the remote. `panic.mode` and
 *   `play.standalone` are refused (`disabled`, 0021 G: the live output); MIDI / the remote keep them.
 */
import type { ApiMethodSpec } from './protocol';

export type ApiParamValue = number | boolean | string | readonly number[];

export type ApiParamInfo = {
  /** Global id `<namespace>.<param>`. */
  id: string;
  namespace: string;
  type: 'float' | 'int' | 'bool' | 'enum' | 'color' | 'vec2' | 'vec3';
  label: string;
  min: number | null;
  max: number | null;
  /** Enum options (null for other types). */
  options: string[] | null;
  /** The shown value (the timeline's while held). */
  value: ApiParamValue;
  /** The value under a hold (what a live write sets); equals `value` when not held. */
  base: ApiParamValue;
  /** 0..1 position of a scalar with a range (null otherwise). */
  normalized: number | null;
  /** `midi: true`: MIDI, the iPhone remote and `params.set` may write it. */
  bindable: boolean;
  /** A timeline track holds it (the remote's `TL` mark). */
  held: boolean;
};

export type ParamsListParams = { bindable?: boolean; namespace?: string };
export type ParamsListResult = { params: ApiParamInfo[] };

export type ParamsSetParams = { id: string; value?: ApiParamValue; normalized?: number };
export type ParamsSetResult = {
  id: string;
  value: ApiParamValue;
  base: ApiParamValue;
  /** The timeline holds it: the shown value did not change (the write is in `base`). */
  held: boolean;
};

const VALUE_SCHEMA = {
  oneOf: [
    { type: 'number' },
    { type: 'boolean' },
    { type: 'string' },
    { type: 'array', items: { type: 'number' } },
  ],
} as const;

const PARAM_SCHEMA = {
  type: 'object',
  required: [
    'id',
    'namespace',
    'type',
    'label',
    'min',
    'max',
    'options',
    'value',
    'base',
    'normalized',
    'bindable',
    'held',
  ],
  properties: {
    id: { type: 'string' },
    namespace: { type: 'string' },
    type: { enum: ['float', 'int', 'bool', 'enum', 'color', 'vec2', 'vec3'] },
    label: { type: 'string' },
    min: { type: ['number', 'null'] },
    max: { type: ['number', 'null'] },
    options: { type: ['array', 'null'], items: { type: 'string' } },
    value: VALUE_SCHEMA,
    base: VALUE_SCHEMA,
    normalized: { type: ['number', 'null'] },
    bindable: { type: 'boolean' },
    held: { type: 'boolean' },
  },
} as const;

export const PARAMS_API_METHODS: readonly ApiMethodSpec[] = [
  {
    name: 'params.list',
    target: 'output',
    traits: { access: 'read' },
    summary:
      "List the live params the output reads (host post, the stage-3 view's while open, triggers / panic): id, type, range or options, the shown value, base (under a timeline hold), normalized 0..1, bindable (midi: true: what MIDI, the iPhone remote and params.set may write) and held (a timeline track holds it: the TL mark). Filter with bindable: true and / or a namespace prefix.",
    params: {
      type: 'object',
      properties: { bindable: { type: 'boolean' }, namespace: { type: 'string' } },
      additionalProperties: false,
    },
    result: {
      type: 'object',
      required: ['params'],
      properties: { params: { type: 'array', items: PARAM_SCHEMA } },
    },
  },
  {
    name: 'params.set',
    target: 'output',
    // depends on the param: a trigger (play.toggle, particles.reset) does more than set a value
    traits: { access: 'write', undo: 'none', effects: ['live'], dynamic: true },
    summary:
      "Set one bindable (midi: true) param, by value or by normalized 0..1 (exactly one of them), as a live write like the HUD: values are brought into the declared range; a param a timeline track holds keeps the track's value (the write lands in base, held: true in the answer). A bool trigger (play.toggle, particles.reset, ...) set to true fires once, as from MIDI (set it back to false before the next press). panic.mode and play.standalone change the live output and are refused with 'disabled' (decision 0021 G). Not bindable / unknown id / wrong type fail with 'invalid'.",
    params: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string' },
        value: VALUE_SCHEMA,
        normalized: { type: 'number', minimum: 0, maximum: 1 },
      },
      additionalProperties: false,
    },
    result: {
      type: 'object',
      required: ['id', 'value', 'base', 'held'],
      properties: {
        id: { type: 'string' },
        value: VALUE_SCHEMA,
        base: VALUE_SCHEMA,
        held: { type: 'boolean' },
      },
    },
  },
];
