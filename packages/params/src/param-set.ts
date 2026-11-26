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

export class ParamSet<Ds extends readonly ParamDecl[] = readonly ParamDecl[]> {
  private readonly vals: Record<string, ParamValue> = {};
  private readonly listeners = new Set<ParamListener>();

  constructor(
    readonly schema: ParamSchema<Ds>,
    initial?: Partial<ParamValues<Ds>>,
  ) {
    for (const d of schema.params) this.vals[d.id] = coerceOrThrow(d, d.default);
    if (initial)
      for (const [k, v] of Object.entries(initial)) this.setAny(k, v as ParamValue, true);
  }

  get id(): string {
    return this.schema.id;
  }

  decl(id: string): ParamDecl {
    const d = this.schema.get(id);
    if (!d) throw new Error(`${this.schema.id}: no param "${id}"`);
    return d;
  }

  has(id: string): boolean {
    return this.schema.get(id) !== undefined;
  }

  get<K extends ParamId<Ds>>(id: K): ParamValues<Ds>[K & keyof ParamValues<Ds>] {
    this.decl(id);
    return this.vals[id] as ParamValues<Ds>[K & keyof ParamValues<Ds>];
  }

  /** Live values object (do not mutate; read every frame without allocating). */
  values(): Readonly<ParamValues<Ds>> {
    return this.vals as ParamValues<Ds>;
  }

  set<K extends ParamId<Ds>>(id: K, value: ParamValues<Ds>[K & keyof ParamValues<Ds>]): void {
    this.setAny(id, value as ParamValue);
  }

  /** Untyped set (registry / bindings / loaders). Throws on unknown ids and wrong types. */
  setAny(id: string, value: ParamValue, silent = false): void {
    const d = this.decl(id);
    const r = coerce(d, value);
    if (!r.ok) throw new Error(`${this.schema.id}.${id}: ${r.error}`);
    const prev = this.vals[id]!;
    if (sameValue(prev, r.value)) return;
    this.vals[id] = r.value;
    if (!silent) for (const cb of this.listeners) cb({ id, value: r.value, previous: prev });
  }

  /** 0..1 position of a scalar param (NaN for non-scalars / range-less numbers). */
  getNormalized(id: ParamId<Ds>): number {
    return toNormalized(this.decl(id), this.vals[id]!);
  }

  /** Set a scalar param from a 0..1 control value. Returns false when it is not normalizable. */
  setNormalized(id: ParamId<Ds>, v01: number): boolean {
    const d = this.decl(id);
    if (!isScalar(d)) return false;
    const v = fromNormalized(d, v01);
    if (v === null) return false;
    this.setAny(id, v);
    return true;
  }

  reset(id?: ParamId<Ds>): void {
    if (id !== undefined) this.setAny(id, this.decl(id).default);
    else for (const d of this.schema.params) this.setAny(d.id, d.default);
  }

  /** Fires after each actual change (not for no-op sets). Returns unsubscribe. */
  subscribe(cb: ParamListener): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** Copy of the current values (arrays are frozen, so a shallow copy is a snapshot). */
  snapshot(): ParamValues<Ds> {
    return { ...this.vals } as ParamValues<Ds>;
  }

  toJSON(): ParamsJson {
    return {
      schema: PARAMS_SCHEMA_ID,
      version: PARAMS_SCHEMA_VERSION,
      set: this.schema.id,
      values: { ...this.vals },
    };
  }

  /**
   * Apply `{ id: value }` (partial). All-or-nothing: on any error nothing changes. Unknown ids
   * are ignored unless `strict`.
   */
  applyValues(values: unknown, opts: LoadOptions = {}): LoadResult {
    if (!isObj(values)) return { ok: false, errors: ['values: expected an object'] };
    const errors: string[] = [];
    const next: [string, ParamValue][] = [];
    for (const [k, v] of Object.entries(values)) {
      const d = this.schema.get(k);
      if (!d) {
        if (opts.strict) errors.push(`values.${k}: unknown param`);
        continue;
      }
      const r = coerce(d, v);
      if (!r.ok) errors.push(`values.${k}: ${r.error}`);
      else if (!opts.liveOnly || isLiveSafe(d)) next.push([k, r.value]);
    }
    if (errors.length > 0) return { ok: false, errors };
    for (const [k, v] of next) this.setAny(k, v);
    return { ok: true, applied: next.map(([k]) => k) };
  }

  /** Load a ParamsJson document (`toJSON()` output, or its JSON text). */
  load(input: unknown, opts: LoadOptions = {}): LoadResult {
    const doc = parseParamsJson(input);
    if (!doc.ok) return doc;
    if (doc.json.set !== this.schema.id)
      return {
        ok: false,
        errors: [
          `set: expected ${JSON.stringify(this.schema.id)}, got ${JSON.stringify(doc.json.set)}`,
        ],
      };
    return this.applyValues(doc.json.values, opts);
  }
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
