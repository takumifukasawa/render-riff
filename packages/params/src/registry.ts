/**
 * ParamRegistry: ParamSets by namespace, so a param has one global id
 * `<namespace>.<param id>` (e.g. `background.frontFill`, `vfx.pointcloud.throttle`).
 * Namespaces may contain dots; resolution takes the longest registered namespace prefix.
 *
 * ControlBindings: N normalized control slots (MIDI `midi[16]`) -> global param ids. A param
 * follows its slot only when that slot's value changes, so values set elsewhere (UI, preset,
 * dev flag) are kept until the bound control actually moves.
 */
import { isMidiBindable, type ParamDecl } from './decl';
import type { ParamSet } from './param-set';
import { setParamNormalized } from './param-set';

export interface ResolvedParam {
  set: ParamSet;
  /** Id inside the set. */
  param: string;
  decl: ParamDecl;
}

/** A second name of a registered set (FU3): `<alias>.<param>` leads to `<namespace>.<param>`. */
export type ParamAlias = {
  /** The namespace of the set it leads to. */
  namespace: string;
  /** Params with another id in that set (alias param -> param of the set). */
  rename?: Readonly<Record<string, string>>;
};

export type ParamRegistry = {
  readonly sets: Map<string, ParamSet>;
  /** Second names (`setParamAlias`). A set registered under the same namespace wins. */
  readonly aliases: Map<string, ParamAlias>;
};

export function createParamRegistry(): ParamRegistry {
  return { sets: new Map(), aliases: new Map() };
}

/** Give a set a second name, change where the name leads, or take it away (null). */
export function setParamAlias(r: ParamRegistry, name: string, alias: ParamAlias | null): void {
  if (alias) r.aliases.set(name, alias);
  else r.aliases.delete(name);
}

/** Register under `namespace` (default: the set's schema id). Returns unregister. */
export function registerParamSet(
  r: ParamRegistry,
  set: ParamSet,
  namespace: string = set.id,
): () => void {
  if (r.sets.has(namespace)) throw new Error(`param namespace ${namespace} already registered`);
  r.sets.set(namespace, set);
  return () => {
    if (r.sets.get(namespace) === set) r.sets.delete(namespace);
  };
}

export function paramNamespaces(r: ParamRegistry): string[] {
  return [...r.sets.keys()];
}

export function getParamSet(r: ParamRegistry, namespace: string): ParamSet | undefined {
  return r.sets.get(namespace);
}

/** The longest namespace of `names` that is a prefix of the id. */
function namespaceOf(names: Iterable<string>, globalId: string): string | null {
  let best: string | null = null;
  for (const ns of names)
    if (globalId.startsWith(`${ns}.`) && (best === null || ns.length > best.length)) best = ns;
  return best;
}

function resolveInSets(r: ParamRegistry, globalId: string): ResolvedParam | null {
  const ns = namespaceOf(r.sets.keys(), globalId);
  if (ns === null) return null;
  const set = r.sets.get(ns)!;
  const param = globalId.slice(ns.length + 1);
  const decl = set.schema.get(param);
  return decl ? { set, param, decl } : null;
}

/** The id an alias leads to (null: no alias has this prefix). */
function throughAlias(r: ParamRegistry, globalId: string): string | null {
  const name = namespaceOf(r.aliases.keys(), globalId);
  if (name === null) return null;
  const a = r.aliases.get(name)!;
  const param = globalId.slice(name.length + 1);
  return `${a.namespace}.${a.rename && Object.hasOwn(a.rename, param) ? a.rename[param]! : param}`;
}

export function resolveParam(r: ParamRegistry, globalId: string): ResolvedParam | null {
  const own = resolveInSets(r, globalId);
  if (own) return own;
  const target = throughAlias(r, globalId);
  return target === null ? null : resolveInSets(r, target);
}

/**
 * The one id a param is listed and saved under: an alias id becomes the id under the real set's
 * namespace; every other id (unknown ones too) is returned as it is.
 */
export function canonicalParamId(r: ParamRegistry, globalId: string): string {
  if (resolveInSets(r, globalId)) return globalId;
  const target = throughAlias(r, globalId);
  return target !== null && resolveInSets(r, target) ? target : globalId;
}

/** Every param once, with its global id (inspector listing; aliases are not listed). */
export function listParams(
  r: ParamRegistry,
): { id: string; namespace: string; decl: ParamDecl; set: ParamSet }[] {
  const out: { id: string; namespace: string; decl: ParamDecl; set: ParamSet }[] = [];
  for (const [ns, set] of r.sets)
    for (const d of set.schema.params)
      out.push({ id: `${ns}.${d.id}`, namespace: ns, decl: d, set });
  return out;
}

/** Slot i -> global param id or null (unbound). */
export type ControlTargets = readonly (string | null)[];

export const CONTROL_TARGETS_SCHEMA_VERSION = 1;

/**
 * Parse `{ version: 1, slots: [id | null, ...] }` (object or text) with `slotCount` entries.
 * Ids are not resolved here (sets may register later); `ControlBindings` checks them.
 */
export function parseControlTargets(
  input: unknown,
  slotCount: number,
): { ok: true; targets: (string | null)[] } | { ok: false; errors: string[] } {
  let v = input;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v);
    } catch (e) {
      return { ok: false, errors: [`json: ${e instanceof Error ? e.message : String(e)}`] };
    }
  }
  const o = v as { version?: unknown; slots?: unknown } | null;
  if (typeof o !== 'object' || o === null || o.version !== CONTROL_TARGETS_SCHEMA_VERSION)
    return {
      ok: false,
      errors: [`expected { version: ${CONTROL_TARGETS_SCHEMA_VERSION}, slots }`],
    };
  if (!Array.isArray(o.slots) || o.slots.length !== slotCount)
    return { ok: false, errors: [`slots: expected ${slotCount} entries`] };
  const errors: string[] = [];
  const targets = o.slots.map((s: unknown, i) => {
    if (s === null) return null;
    if (typeof s !== 'string' || s.length === 0) {
      errors.push(`slots[${i}]: expected a param id or null`);
      return null;
    }
    return s;
  });
  return errors.length > 0 ? { ok: false, errors } : { ok: true, targets };
}

/** Minimal logger (the package has no DOM / Node typings). */
export interface WarnLog {
  warn(message: string): void;
}
const defaultLog: WarnLog = {
  warn: (m) => (globalThis as { console?: WarnLog }).console?.warn(m),
};

export type ControlBindings = {
  readonly registry: ParamRegistry;
  targets: ControlTargets;
  prev: Float32Array;
  readonly warned: Set<string>;
  readonly log: WarnLog;
};

/**
 * @param initial current control values (e.g. the live MIDI slots); only later changes move
 *   params. Default: all NaN = the first value of every slot counts as a change.
 */
export function createControlBindings(
  registry: ParamRegistry,
  targets: ControlTargets,
  initial?: ArrayLike<number>,
  log: WarnLog = defaultLog,
): ControlBindings {
  const prev = new Float32Array(targets.length).fill(NaN);
  if (initial) for (let i = 0; i < prev.length; i++) prev[i] = initial[i] ?? NaN;
  return { registry, targets, prev, warned: new Set(), log };
}

export function controlTargets(b: ControlBindings): ControlTargets {
  return b.targets;
}

export function setControlTargets(b: ControlBindings, t: ControlTargets): void {
  const prev = new Float32Array(t.length).fill(NaN);
  prev.set(b.prev.subarray(0, Math.min(t.length, b.prev.length)));
  b.prev = prev;
  b.targets = t;
}

/** Problems with the current targets against the registry (unknown / not bindable). */
export function checkControlBindings(b: ControlBindings): string[] {
  const e: string[] = [];
  b.targets.forEach((id, i) => {
    if (id === null) return;
    const r = resolveParam(b.registry, id);
    if (!r) e.push(`slot ${i}: unknown param ${id}`);
    else if (!isMidiBindable(r.decl)) e.push(`slot ${i}: ${id} is not midi-bindable`);
  });
  return e;
}

/** Feed the current control values; changed slots set their param (normalized). */
export function applyControlSlots(b: ControlBindings, slots: ArrayLike<number>): void {
  for (let i = 0; i < b.targets.length; i++) {
    const v = slots[i] ?? 0;
    if (Object.is(b.prev[i], Math.fround(v))) continue;
    b.prev[i] = v;
    const id = b.targets[i];
    if (!id) continue;
    const r = resolveParam(b.registry, id);
    if (!r || !isMidiBindable(r.decl)) {
      if (!b.warned.has(id)) {
        b.warned.add(id);
        b.log.warn(`[params] control slot ${i}: ${id} is not a bindable param (ignored)`);
      }
      continue;
    }
    setParamNormalized(r.set, r.param, v, 'midi');
  }
}
