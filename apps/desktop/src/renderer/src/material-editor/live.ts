/**
 * M3c (plan f4-m3-materials.md D9): the live values of the materials (`material.<id>.<param>`, M3a)
 * as the editor window knows them, from `hud.tick` (4 Hz): what the meshes are drawn with now, MIDI
 * and timelines included, and which of them a timeline holds.
 *
 * A tick is up to 250 ms old. So a value this window just wrote counts at once (`settle`, until a
 * tick has it), and the live value of a param whose FILE value changed is not known until the next
 * tick (the output wrote the file's value to it). Plain data + functions.
 */
import type { ParamValue } from '@render-riff/params';
import { sameLive } from '../vfx-stack/live';

/** A value of a material: a declared `vec4` has no live type and is 4 floats `<name>_x` .. `_w`. */
export type LiveField = { name: string; vec4: boolean };
export type LiveNumberOrVector = number | boolean | readonly number[];

/** What a tick says: the live params by global id, and the ids a timeline holds. */
export type MaterialTick = {
  post: Readonly<Record<string, ParamValue>>;
  held?: readonly string[];
};

export type MaterialLive = {
  /** The `material.*` values of the last tick (empty: no output). */
  values: ReadonlyMap<string, ParamValue>;
  held: ReadonlySet<string>;
  /** Ids whose file value changed since the last tick. */
  readonly stale: Set<string>;
  /** Written by this window; `until` = when to believe the ticks again whatever they say. */
  readonly settling: Map<string, { value: ParamValue; until: number }>;
  /** What each source last said a material's file holds (`noteFileValues`). */
  readonly files: Map<string, Readonly<Record<string, unknown>>>;
  /**
   * Material -> the live ids two of its declared params ask for (`foo_x`: a float of that name and
   * the first number of a vec4 `foo`) -> the one that has it (`noteLiveParams`).
   */
  readonly owners: Map<string, ReadonlyMap<string, string>>;
  /** Moves when an answer of `liveMaterialValue` / `isTimelineHeld` may have changed. */
  revision: number;
  readonly listeners: Set<() => void>;
};

const PREFIX = 'material.';
/** Two ticks and the way there. */
const SETTLE_MS = 1000;
const AXES = ['x', 'y', 'z', 'w'];

export const createMaterialLive = (): MaterialLive => ({
  values: new Map(),
  held: new Set(),
  stale: new Set(),
  settling: new Map(),
  files: new Map(),
  owners: new Map(),
  revision: 0,
  listeners: new Set(),
});

export function subscribeMaterialLive(s: MaterialLive, cb: () => void): () => void {
  s.listeners.add(cb);
  return () => void s.listeners.delete(cb);
}

function changed(s: MaterialLive): void {
  s.revision++;
  for (const cb of [...s.listeners]) cb();
}

export const sameMaterialValue = (a: unknown, b: unknown): boolean =>
  Array.isArray(a) && Array.isArray(b)
    ? a.length === b.length && a.every((x, i) => sameLive(x as number, b[i] as number))
    : sameLive(a as ParamValue, b as ParamValue);

/** One `hud.tick` (null: the output is gone). */
export function tickMaterialLive(s: MaterialLive, tick: MaterialTick | null, now: number): void {
  const values = new Map(Object.entries(tick?.post ?? {}).filter(([id]) => id.startsWith(PREFIX)));
  const held = new Set((tick?.held ?? []).filter((id) => id.startsWith(PREFIX)));
  const same =
    s.stale.size === 0 &&
    s.settling.size === 0 &&
    held.size === s.held.size &&
    [...held].every((id) => s.held.has(id)) &&
    values.size === s.values.size &&
    [...values].every(([id, v]) => s.values.has(id) && sameMaterialValue(v, s.values.get(id)));
  if (same) return;
  s.values = values;
  s.held = held;
  s.stale.clear();
  for (const [id, { value, until }] of [...s.settling])
    if (!values.has(id) || now >= until || sameMaterialValue(values.get(id), value))
      s.settling.delete(id);
  changed(s);
}

type LivePart = { id: string; at?: number };

/** The live ids a field asks for, each with how to read its part of the field's value. */
const idsOf = (material: string, f: LiveField): LivePart[] =>
  f.vec4
    ? AXES.map((axis, at) => ({ id: `${PREFIX}${material}.${f.name}_${axis}`, at }))
    : [{ id: `${PREFIX}${material}.${f.name}` }];

/** The live params of a field: the ids it asks for that are not another declared param's. */
function partsOf(s: MaterialLive, material: string, f: LiveField): LivePart[] {
  const ids = idsOf(material, f);
  const owners = s.owners.get(material);
  return owners ? ids.filter(({ id }) => (owners.get(id) ?? f.name) === f.name) : ids;
}

const NO_OWNERS: ReadonlyMap<string, string> = new Map();

/** What the shader of `material` declares, in its order: the first to ask for a live id has it. */
export function noteLiveParams(
  s: MaterialLive,
  material: string,
  params: readonly { name: string; type: string }[],
): void {
  const first = new Map<string, string>();
  const owners = new Map<string, string>();
  for (const { name, type } of params)
    for (const { id } of idsOf(material, { name, vec4: type === 'vec4' })) {
      const owner = first.get(id);
      if (owner === undefined) first.set(id, name);
      else owners.set(id, owner);
    }
  const before = s.owners.get(material) ?? NO_OWNERS;
  if (before.size === owners.size && [...owners].every(([id, o]) => before.get(id) === o)) return;
  if (owners.size > 0) s.owners.set(material, owners);
  else s.owners.delete(material);
  changed(s);
}

const partOf = (value: LiveNumberOrVector, at: number | undefined): ParamValue =>
  (at === undefined ? value : (value as readonly number[])[at]!) as ParamValue;

/** What the field is drawn with now (null: not known, or it has no live param). */
export function liveMaterialValue(
  s: MaterialLive,
  material: string,
  f: LiveField,
): LiveNumberOrVector | null {
  const own = partsOf(s, material, f);
  if (own.length < (f.vec4 ? AXES.length : 1)) return null; // (some of) it is not live
  const parts = own.map(
    ({ id }) => s.settling.get(id)?.value ?? (s.stale.has(id) ? undefined : s.values.get(id)),
  );
  if (parts.some((v) => v === undefined)) return null;
  return (f.vec4 ? parts : parts[0]!) as LiveNumberOrVector;
}

/** A timeline holds the field, or one of its numbers. */
export const isTimelineHeld = (s: MaterialLive, material: string, f: LiveField): boolean =>
  partsOf(s, material, f).some(({ id }) => s.held.has(id));

/**
 * The writes that show `value` on every mesh of the material: only of params the output has, and of
 * `also` (known to it before: after a reload its values are not known until the first tick).
 */
export const liveWrites = (
  s: MaterialLive,
  material: string,
  f: LiveField,
  value: LiveNumberOrVector,
  also?: ReadonlySet<string>,
): { id: string; value: ParamValue }[] =>
  partsOf(s, material, f)
    .filter(({ id }) => s.values.has(id) || also?.has(id))
    .map(({ id, at }) => ({ id, value: partOf(value, at) }));

/** This window wrote `value`: it is the live value, whatever a tick on its way says. */
export function settleMaterialLive(
  s: MaterialLive,
  material: string,
  f: LiveField,
  value: LiveNumberOrVector,
  now: number,
  also?: ReadonlySet<string>,
): void {
  const writes = liveWrites(s, material, f, value, also);
  if (writes.length === 0) return;
  for (const w of writes) s.settling.set(w.id, { value: w.value, until: now + SETTLE_MS });
  changed(s);
}

/**
 * `source` (the shown document, the output's report) says the file of `material` has `values` now:
 * the live values of those that changed are not known until the next tick.
 */
export function noteFileValues(
  s: MaterialLive,
  source: string,
  material: string,
  values: Readonly<Record<string, unknown>>,
): void {
  const key = `${source}/${material}`;
  const before = s.files.get(key);
  s.files.set(key, values);
  if (!before) return;
  let any = false;
  for (const [name, v] of Object.entries(values)) {
    if (!Object.hasOwn(before, name) || sameMaterialValue(before[name], v)) continue;
    any = true;
    for (const vec4 of [false, true])
      for (const { id, at } of partsOf(s, material, { name, vec4 })) {
        if (!s.values.has(id)) continue;
        s.stale.add(id);
        // written before this change of the file (an undo right after an edit)
        const wrote = s.settling.get(id);
        if (wrote && !sameMaterialValue(wrote.value, partOf(v as LiveNumberOrVector, at)))
          s.settling.delete(id);
      }
  }
  if (any) changed(s);
}

let page: MaterialLive | null = null;
/** The editor page's (fed by page.ts). */
export const pageMaterialLive = (): MaterialLive => (page ??= createMaterialLive());
