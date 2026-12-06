/**
 * Command arguments as JSON Schema (AI02, decision 0021 D): the schema a command declares is the
 * one source of its argument shape. The external API validates `commands.run` args with it and
 * lists it in `commands.list`; the palette's one-word argument (`panic.set safe`) is derived from
 * it (`paletteArgOf`: the enum of a string, or of the one required string property of an object).
 *
 * The validator covers the subset the commands use: `type` (one or a list), `enum`, `const`,
 * `properties`, `required`, `additionalProperties` (false or a schema), `items`, `minLength`,
 * `maxLength`, `pattern`, `minimum`, `maximum`, `minItems`, `maxItems`. Other keywords are ignored.
 * Plain data + functions; no DOM.
 */
import type { JsonSchema } from '../../../shared/api/protocol';

export type { JsonSchema };

/** Where the value broke the schema (keys / indices from the validated root) and why. */
export type SchemaProblem = { path: (string | number)[]; message: string };

/** What a command's `args` look like (decision 0021 D). */
export type CommandArgs = {
  /** JSON Schema of `args`. */
  schema: JsonSchema;
  /**
   * The command also runs without args (its no-argument action, e.g. "ask in the palette" or "the
   * active function's text"). Default: args are required.
   */
  optional?: boolean;
  /**
   * A problem the schema cannot state (a name that is taken): null = fine. Shown on the palette's
   * free-text row; the API answers `invalid` with it.
   */
  check?: (args: unknown) => string | null;
};

const typeOf = (v: unknown): string => {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  return typeof v;
};

const typeMatches = (want: string, v: unknown): boolean => {
  const t = typeOf(v);
  if (want === 'number') return t === 'number' || t === 'integer';
  return want === t;
};

const show = (v: unknown): string => JSON.stringify(v) ?? String(v);

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const deepEqual = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  if (isRecord(a) && isRecord(b)) {
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every((k) => deepEqual(a[k], b[k]));
  }
  return false;
};

/** The first place `value` breaks `schema` (depth first, in key order), or null. */
export function validateSchema(
  schema: JsonSchema,
  value: unknown,
  path: (string | number)[] = [],
): SchemaProblem | null {
  const fail = (message: string): SchemaProblem => ({ path, message });
  const type = schema['type'];
  if (type !== undefined) {
    const types = Array.isArray(type) ? (type as string[]) : [type as string];
    if (!types.some((t) => typeMatches(t, value)))
      return fail(`expected ${types.join(' | ')}, got ${typeOf(value)}`);
  }
  if ('const' in schema && !deepEqual(schema['const'], value))
    return fail(`expected ${show(schema['const'])}`);
  const en = schema['enum'];
  if (Array.isArray(en) && !en.some((x) => deepEqual(x, value)))
    return fail(`expected one of ${en.map(show).join(', ')}`);
  if (typeof value === 'string') {
    const min = schema['minLength'];
    const max = schema['maxLength'];
    const pattern = schema['pattern'];
    if (typeof min === 'number' && value.length < min) return fail(`at least ${min} characters`);
    if (typeof max === 'number' && value.length > max) return fail(`at most ${max} characters`);
    if (typeof pattern === 'string' && !new RegExp(pattern, 'u').test(value))
      return fail(`does not match ${pattern}`);
  }
  if (typeof value === 'number') {
    const min = schema['minimum'];
    const max = schema['maximum'];
    if (typeof min === 'number' && value < min) return fail(`at least ${min}`);
    if (typeof max === 'number' && value > max) return fail(`at most ${max}`);
  }
  if (Array.isArray(value)) {
    const min = schema['minItems'];
    const max = schema['maxItems'];
    if (typeof min === 'number' && value.length < min) return fail(`at least ${min} items`);
    if (typeof max === 'number' && value.length > max) return fail(`at most ${max} items`);
    const items = schema['items'];
    if (isRecord(items))
      for (let i = 0; i < value.length; i++) {
        const p = validateSchema(items, value[i], [...path, i]);
        if (p) return p;
      }
  }
  if (isRecord(value)) {
    const props = isRecord(schema['properties'])
      ? (schema['properties'] as Record<string, JsonSchema>)
      : {};
    const required = Array.isArray(schema['required']) ? (schema['required'] as string[]) : [];
    for (const k of required)
      if (!(k in value) || value[k] === undefined)
        return { path: [...path, k], message: 'required' };
    const extra = schema['additionalProperties'];
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      const sub = props[k];
      if (sub) {
        const p = validateSchema(sub, v, [...path, k]);
        if (p) return p;
      } else if (extra === false) {
        return { path: [...path, k], message: 'unknown property' };
      } else if (isRecord(extra)) {
        const p = validateSchema(extra, v, [...path, k]);
        if (p) return p;
      }
    }
  }
  return null;
}

/**
 * The problem with `args` for a command declaring `spec` (null = it may run with them): no spec =
 * takes no args; `undefined` = no args (fine only when optional); else the schema, then `check`.
 */
export function argsProblem(spec: CommandArgs | undefined, args: unknown): SchemaProblem | null {
  if (args === undefined) {
    if (!spec || spec.optional) return null;
    return { path: [], message: 'this command needs args' };
  }
  if (!spec) return { path: [], message: 'this command takes no args' };
  const p = validateSchema(spec.schema, args);
  if (p) return p;
  const c = spec.check?.(args) ?? null;
  return c === null ? null : { path: [], message: c };
}

/** The palette's one-word argument, derived from the schema (never declared separately). */
export type PaletteArg = {
  /** The words the palette offers (the schema's enum; empty for free text). */
  values: readonly string[];
  /** The chosen word as the command's `args`. */
  toArgs: (value: string) => unknown;
  /** The palette completes the argument instead of running without one (args not optional). */
  required?: boolean;
  /** Free text (a string without an enum): the typed word is a row too, blocked by the problem. */
  free?: (text: string) => string | null;
};

const isStringSchema = (s: unknown): s is JsonSchema =>
  isRecord(s) &&
  (s['type'] === 'string' ||
    (Array.isArray(s['enum']) && s['enum'].every((x) => typeof x === 'string')));

/**
 * The palette argument of `spec`: a string schema (the word is the args), or an object whose one
 * required property is a string (the word is that property). Anything else: null (the palette
 * runs the command without args).
 */
export function paletteArgOf(spec: CommandArgs | undefined): PaletteArg | null {
  if (!spec) return null;
  const s = spec.schema;
  let word: JsonSchema;
  let toArgs: (v: string) => unknown;
  if (isStringSchema(s) && s['type'] !== 'object') {
    word = s;
    toArgs = (v) => v;
  } else {
    const props = isRecord(s['properties']) ? (s['properties'] as Record<string, unknown>) : {};
    const required = Array.isArray(s['required']) ? (s['required'] as string[]) : [];
    const key = required[0];
    const sub = key === undefined ? undefined : props[key];
    if (required.length !== 1 || key === undefined || !isStringSchema(sub)) return null;
    word = sub;
    toArgs = (v) => ({ [key]: v });
  }
  const en = word['enum'];
  const values = Array.isArray(en) ? (en as string[]) : [];
  const out: PaletteArg = { values, toArgs, required: !spec.optional };
  if (!Array.isArray(en))
    out.free = (text) => {
      const args = toArgs(text);
      return spec.check?.(args) ?? validateSchema(s, args)?.message ?? null;
    };
  return out;
}

/** A string argument: one of `values`. */
export const enumArgSchema = (values: readonly string[]): JsonSchema => ({
  type: 'string',
  enum: [...values],
});

/** An object argument `{ [key]: <schema> }` (required, nothing else). */
export const objectArgSchema = (key: string, value: JsonSchema): JsonSchema => ({
  type: 'object',
  required: [key],
  properties: { [key]: value },
  additionalProperties: false,
});
