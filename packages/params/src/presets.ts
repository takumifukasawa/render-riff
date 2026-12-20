/**
 * Presets: named value snapshots of one ParamSet schema. `replace` = every param not in the
 * preset goes back to its default; `merge` = only the preset's values change. `liveOnly` skips
 * params that are not liveSafe (switching looks while performing).
 */
import { coerce, type ParamDecl, type ParamValue } from './decl';
import type { LoadResult, ParamSet } from './param-set';
import { snapshotParams, paramDecl, applyParamValues } from './param-set';

export const PRESETS_SCHEMA_ID = 'render-riff.params-presets';
export const PRESETS_SCHEMA_VERSION = 1;

export interface Preset {
  name: string;
  /** Partial `{ id: value }`; ids unknown to the schema are kept but ignored on apply. */
  values: Record<string, ParamValue>;
}

export interface PresetsJson {
  schema: typeof PRESETS_SCHEMA_ID;
  version: typeof PRESETS_SCHEMA_VERSION;
  set: string;
  presets: Preset[];
}

export interface ApplyPresetOptions {
  /** Default `replace`. */
  mode?: 'replace' | 'merge';
  liveOnly?: boolean;
}

/** Snapshot `set` (optionally only `ids`) as a preset. */
export function capturePreset(set: ParamSet, name: string, ids?: readonly string[]): Preset {
  const all = snapshotParams(set) as Record<string, ParamValue>;
  const values: Record<string, ParamValue> = {};
  for (const k of ids ?? Object.keys(all)) {
    paramDecl(set, k);
    values[k] = all[k]!;
  }
  return { name, values };
}

export function applyPreset(
  set: ParamSet,
  preset: Preset,
  opts: ApplyPresetOptions = {},
): LoadResult {
  const values: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  if ((opts.mode ?? 'replace') === 'replace')
    for (const d of set.schema.params) values[d.id] = d.default;
  for (const [k, x] of Object.entries(preset.values)) if (!FORBIDDEN_KEYS.has(k)) values[k] = x;
  return applyParamValues(set, values, { liveOnly: opts.liveOnly });
}

/** Keys that must never be accepted as preset value ids (prototype pollution vectors). */
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Ordered, name-unique presets for one schema id. */
export type PresetBank = {
  readonly setId: string;
  readonly list: Preset[];
};

export function createPresetBank(setId: string, presets: readonly Preset[] = []): PresetBank {
  const bank: PresetBank = { setId, list: [] };
  for (const p of presets) putPreset(bank, p);
  return bank;
}

export function presetNames(b: PresetBank): string[] {
  return b.list.map((p) => p.name);
}

export function getPreset(b: PresetBank, name: string): Preset | undefined {
  return b.list.find((p) => p.name === name);
}

/** Insert or replace by name (keeps the position of a replaced preset). */
export function putPreset(b: PresetBank, p: Preset): void {
  if (typeof p.name !== 'string' || p.name.length === 0) throw new Error('preset: name required');
  const values = Object.create(null) as Record<string, ParamValue>;
  for (const [k, x] of Object.entries(p.values)) if (!FORBIDDEN_KEYS.has(k)) values[k] = x;
  const copy = { name: p.name, values };
  const i = b.list.findIndex((x) => x.name === p.name);
  if (i >= 0) b.list[i] = copy;
  else b.list.push(copy);
}

export function savePreset(
  b: PresetBank,
  set: ParamSet,
  name: string,
  ids?: readonly string[],
): Preset {
  if (set.id !== b.setId) throw new Error(`preset bank ${b.setId}: set ${set.id}`);
  const p = capturePreset(set, name, ids);
  putPreset(b, p);
  return p;
}

export function removePreset(b: PresetBank, name: string): boolean {
  const i = b.list.findIndex((x) => x.name === name);
  if (i < 0) return false;
  b.list.splice(i, 1);
  return true;
}

export function applyBankPreset(
  b: PresetBank,
  set: ParamSet,
  name: string,
  opts?: ApplyPresetOptions,
): LoadResult {
  const p = getPreset(b, name);
  if (!p) return { ok: false, errors: [`no preset ${JSON.stringify(name)}`] };
  if (set.id !== b.setId)
    return { ok: false, errors: [`preset bank ${b.setId} cannot apply to set ${set.id}`] };
  return applyPreset(set, p, opts);
}

export function presetBankToJSON(b: PresetBank): PresetsJson {
  return {
    schema: PRESETS_SCHEMA_ID,
    version: PRESETS_SCHEMA_VERSION,
    set: b.setId,
    presets: b.list.map((p) => ({ name: p.name, values: { ...p.values } })),
  };
}

/**
 * Parse a PresetsJson (object or text). With `decls`, every known value is validated against
 * its declaration and ids not declared are dropped. Without `decls` unknown ids are kept (forward
 * compatibility). `__proto__` / `constructor` / `prototype` are always dropped; values are
 * prototype-less objects.
 */
export function parsePresets(
  input: unknown,
  decls?: readonly ParamDecl[],
): { ok: true; bank: PresetBank } | { ok: false; errors: string[] } {
  let v = input;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v);
    } catch (e) {
      return { ok: false, errors: [`json: ${e instanceof Error ? e.message : String(e)}`] };
    }
  }
  if (!isObj(v)) return { ok: false, errors: ['expected an object'] };
  const errors: string[] = [];
  if (v['schema'] !== PRESETS_SCHEMA_ID) errors.push(`schema: expected "${PRESETS_SCHEMA_ID}"`);
  if (v['version'] !== PRESETS_SCHEMA_VERSION)
    errors.push(`version: expected ${PRESETS_SCHEMA_VERSION}, got ${JSON.stringify(v['version'])}`);
  if (typeof v['set'] !== 'string') errors.push('set: expected a string');
  if (!Array.isArray(v['presets'])) errors.push('presets: expected an array');
  if (errors.length > 0) return { ok: false, errors };
  const byId = new Map((decls ?? []).map((d) => [d.id, d]));
  const names = new Set<string>();
  const presets: Preset[] = [];
  (v['presets'] as unknown[]).forEach((p, i) => {
    const at = `presets[${i}]`;
    if (!isObj(p) || typeof p['name'] !== 'string' || p['name'].length === 0 || !isObj(p['values']))
      return errors.push(`${at}: expected { name, values }`);
    if (names.has(p['name']))
      return errors.push(`${at}: duplicate name ${JSON.stringify(p['name'])}`);
    names.add(p['name']);
    // Own-key enumeration (JSON.parse makes `__proto__` an own key); the result has no prototype.
    const values = Object.create(null) as Record<string, ParamValue>;
    for (const [k, x] of Object.entries(p['values'])) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      const d = byId.get(k);
      if (decls && !d) continue; // undeclared for this schema: dropped
      if (d) {
        const r = coerce(d, x);
        if (!r.ok) errors.push(`${at}.values.${k}: ${r.error}`);
      }
      values[k] = x as ParamValue;
    }
    presets.push({ name: p['name'], values });
  });
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, bank: createPresetBank(v['set'] as string, presets) };
}
