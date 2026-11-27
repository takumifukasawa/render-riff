/**
 * ParamSchema (a validated, named declaration list) and ParamSet (its live values).
 *
 * - typed get / set (set validates, clamps and snaps; wrong types throw)
 * - normalized get / set (0..1, for MIDI knobs; scalar params only)
 * - change subscription (fires only on an actual change)
 * - JSON (de)serialization with a schema version and per-value validation
 */
import {
  coerce,
  declErrors,
  fromNormalized,
  isLiveSafe,
  isScalar,
  sameValue,
  toNormalized,
  type ParamDecl,
  type ParamId,
  type ParamValue,
  type ParamValues,
} from './decl';

export const PARAMS_SCHEMA_ID = 'render-riff.params';
export const PARAMS_SCHEMA_VERSION = 1;

export interface ParamSchema<Ds extends readonly ParamDecl[] = readonly ParamDecl[]> {
  /** Names the set in JSON (`set`) and presets; e.g. `background`, `vfx.pointcloud`. */
  readonly id: string;
  readonly params: Ds;
  get(id: string): ParamDecl | undefined;
}

/**
 * Declare a param set. Throws on invalid declarations (programmer error), so a schema that
 * exists is valid. `const` keeps literal ids and enum options for typed get / set.
 */
export function defineParams<const Ds extends readonly ParamDecl[]>(
  id: string,
  params: Ds,
): ParamSchema<Ds> {
  const errors: string[] = [];
  const byId = new Map<string, ParamDecl>();
  for (const d of params) {
    errors.push(...declErrors(d));
    if (byId.has(d.id)) errors.push(`param ${JSON.stringify(d.id)}: duplicate id`);
    byId.set(d.id, d);
  }
  if (errors.length > 0) throw new Error(`defineParams(${id}): ${errors.join('; ')}`);
  return { id, params, get: (k) => byId.get(k) };
}

export type ParamChange = { id: string; value: ParamValue; previous: ParamValue };
export type ParamListener = (change: ParamChange) => void;

/** Serialized form of a ParamSet (see README "JSON"). */
export interface ParamsJson {
  schema: typeof PARAMS_SCHEMA_ID;
  version: typeof PARAMS_SCHEMA_VERSION;
  set: string;
  values: Record<string, ParamValue>;
}

export type LoadResult = { ok: true; applied: string[] } | { ok: false; errors: string[] };

export interface LoadOptions {
  /** Unknown ids are errors (default false: ignored, so older / newer files still load). */
  strict?: boolean;
  /** Only liveSafe params are changed (others are left as they are). */
  liveOnly?: boolean;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export type ParamSet<Ds extends readonly ParamDecl[] = readonly ParamDecl[]> = {
  readonly schema: ParamSchema<Ds>;
  readonly id: string;
  readonly vals: Record<string, ParamValue>;
  readonly listeners: Set<ParamListener>;
};

export function createParamSet<Ds extends readonly ParamDecl[] = readonly ParamDecl[]>(
  schema: ParamSchema<Ds>,
  initial?: Partial<ParamValues<Ds>>,
): ParamSet<Ds> {
  const vals: Record<string, ParamValue> = {};
  for (const d of schema.params) vals[d.id] = coerceOrThrow(d, d.default);
  const set: ParamSet<Ds> = { schema, id: schema.id, vals, listeners: new Set() };
  if (initial)
    for (const [k, v] of Object.entries(initial)) setParamAny(set, k, v as ParamValue, true);
  return set;
}

export function paramDecl(p: ParamSet<readonly ParamDecl[]>, id: string): ParamDecl {
  const d = p.schema.get(id);
  if (!d) throw new Error(`${p.schema.id}: no param "${id}"`);
  return d;
}

export function hasParam(p: ParamSet<readonly ParamDecl[]>, id: string): boolean {
  return p.schema.get(id) !== undefined;
}

export function getParam<Ds extends readonly ParamDecl[], K extends ParamId<Ds>>(
  p: ParamSet<Ds>,
  id: K,
): ParamValues<Ds>[K & keyof ParamValues<Ds>] {
  paramDecl(p, id);
  return p.vals[id] as ParamValues<Ds>[K & keyof ParamValues<Ds>];
}

/** Live values object (do not mutate; read every frame without allocating). */
export function paramValues<Ds extends readonly ParamDecl[]>(
  p: ParamSet<Ds>,
): Readonly<ParamValues<Ds>> {
  return p.vals as ParamValues<Ds>;
}

export function setParam<Ds extends readonly ParamDecl[], K extends ParamId<Ds>>(
  p: ParamSet<Ds>,
  id: K,
  value: ParamValues<Ds>[K & keyof ParamValues<Ds>],
): void {
  setParamAny(p, id, value as ParamValue);
}

/** Untyped set (registry / bindings / loaders). Throws on unknown ids and wrong types. */
export function setParamAny<Ds extends readonly ParamDecl[]>(
  p: ParamSet<Ds>,
  id: string,
  value: ParamValue,
  silent = false,
): void {
  const d = paramDecl(p, id);
  const r = coerce(d, value);
  if (!r.ok) throw new Error(`${p.schema.id}.${id}: ${r.error}`);
  const prev = p.vals[id]!;
  if (sameValue(prev, r.value)) return;
  p.vals[id] = r.value;
  if (!silent) for (const cb of p.listeners) cb({ id, value: r.value, previous: prev });
}

/** 0..1 position of a scalar param (NaN for non-scalars / range-less numbers). */
export function getParamNormalized<Ds extends readonly ParamDecl[]>(
  p: ParamSet<Ds>,
  id: ParamId<Ds>,
): number {
  return toNormalized(paramDecl(p, id), p.vals[id]!);
}

/** Set a scalar param from a 0..1 control value. Returns false when it is not normalizable. */
export function setParamNormalized<Ds extends readonly ParamDecl[]>(
  p: ParamSet<Ds>,
  id: ParamId<Ds>,
  v01: number,
): boolean {
  const d = paramDecl(p, id);
  if (!isScalar(d)) return false;
  const v = fromNormalized(d, v01);
  if (v === null) return false;
  setParamAny(p, id, v);
  return true;
}

export function resetParams<Ds extends readonly ParamDecl[]>(
  p: ParamSet<Ds>,
  id?: ParamId<Ds>,
): void {
  if (id !== undefined) setParamAny(p, id, paramDecl(p, id).default);
  else for (const d of p.schema.params) setParamAny(p, d.id, d.default);
}

/** Fires after each actual change (not for no-op sets). Returns unsubscribe. */
export function subscribeParams<Ds extends readonly ParamDecl[]>(
  p: ParamSet<Ds>,
  cb: ParamListener,
): () => void {
  p.listeners.add(cb);
  return () => p.listeners.delete(cb);
}

/** Copy of the current values (arrays are frozen, so a shallow copy is a snapshot). */
export function snapshotParams<Ds extends readonly ParamDecl[]>(p: ParamSet<Ds>): ParamValues<Ds> {
  return { ...p.vals } as ParamValues<Ds>;
}

export function paramSetToJSON<Ds extends readonly ParamDecl[]>(p: ParamSet<Ds>): ParamsJson {
  return {
    schema: PARAMS_SCHEMA_ID,
    version: PARAMS_SCHEMA_VERSION,
    set: p.schema.id,
    values: { ...p.vals },
  };
}

/**
 * Apply `{ id: value }` (partial). All-or-nothing: on any error nothing changes. Unknown ids
 * are ignored unless `strict`.
 */
export function applyParamValues<Ds extends readonly ParamDecl[]>(
  p: ParamSet<Ds>,
  values: unknown,
  opts: LoadOptions = {},
): LoadResult {
  if (!isObj(values)) return { ok: false, errors: ['values: expected an object'] };
  const errors: string[] = [];
  const next: [string, ParamValue][] = [];
  for (const [k, v] of Object.entries(values)) {
    const d = p.schema.get(k);
    if (!d) {
      if (opts.strict) errors.push(`values.${k}: unknown param`);
      continue;
    }
    const r = coerce(d, v);
    if (!r.ok) errors.push(`values.${k}: ${r.error}`);
    else if (!opts.liveOnly || isLiveSafe(d)) next.push([k, r.value]);
  }
  if (errors.length > 0) return { ok: false, errors };
  for (const [k, v] of next) setParamAny(p, k, v);
  return { ok: true, applied: next.map(([k]) => k) };
}

/** Load a ParamsJson document (`paramSetToJSON()` output, or its JSON text). */
export function loadParamSet<Ds extends readonly ParamDecl[]>(
  p: ParamSet<Ds>,
  input: unknown,
  opts: LoadOptions = {},
): LoadResult {
  const doc = parseParamsJson(input);
  if (!doc.ok) return doc;
  if (doc.json.set !== p.schema.id)
    return {
      ok: false,
      errors: [`set: expected ${JSON.stringify(p.schema.id)}, got ${JSON.stringify(doc.json.set)}`],
    };
  return applyParamValues(p, doc.json.values, opts);
}

function coerceOrThrow(d: ParamDecl, v: unknown): ParamValue {
  const r = coerce(d, v);
  if (!r.ok) throw new Error(`param ${d.id}: ${r.error}`);
  return r.value;
}

/** Envelope check of a ParamsJson (values are validated against a schema by ParamSet.load). */
export function parseParamsJson(
  input: unknown,
): { ok: true; json: ParamsJson } | { ok: false; errors: string[] } {
  let v = input;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v);
    } catch (e) {
      return { ok: false, errors: [`json: ${e instanceof Error ? e.message : String(e)}`] };
    }
  }
  const errors: string[] = [];
  if (!isObj(v)) return { ok: false, errors: ['expected an object'] };
  if (v['schema'] !== PARAMS_SCHEMA_ID) errors.push(`schema: expected "${PARAMS_SCHEMA_ID}"`);
  if (v['version'] !== PARAMS_SCHEMA_VERSION)
    errors.push(`version: expected ${PARAMS_SCHEMA_VERSION}, got ${JSON.stringify(v['version'])}`);
  if (typeof v['set'] !== 'string') errors.push('set: expected a string');
  if (!isObj(v['values'])) errors.push('values: expected an object');
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, json: v as unknown as ParamsJson };
}
