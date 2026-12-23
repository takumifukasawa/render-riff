/**
 * VI2 (plan vfx-entity-instances.md A): where a particles entity's VFX overrides live in the scene
 * (`components.<id>.data.params.<module>.<param>`, `data.throttle`) and the one scene op that
 * writes or removes one (VO1: or the three params of a colour). A `set` op creates no containers, so a write starts at the first missing
 * object and a removal takes the objects it empties: the scene keeps no leftovers. No React.
 */
import type { ComponentItem, Entity, ScenePath } from '@render-riff/scene';
import { setEntityValue } from '../scene/scene-edits';
import type { EditorScene } from '../scene/scene-store';

/** One overridable value (the shape `vfx.preview` takes): a module param, or the Throttle. */
export type OverrideAt = { module?: string; param: string };
export type OverrideValue = number | boolean | string;

/** The declaration id of the Throttle row (`vfx.live` answers it apart from the params). */
export const THROTTLE_AT: OverrideAt = { param: 'throttle' };

/** `<module>.<param>` of a lane param declaration. */
export function overrideAt(declId: string): OverrideAt {
  const dot = declId.indexOf('.');
  return { module: declId.slice(0, dot), param: declId.slice(dot + 1) };
}

export const particlesOf = (e: Entity | undefined): ComponentItem | undefined =>
  e?.components.find((c) => c.type === 'particles');

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const keysOf = (at: OverrideAt): string[] =>
  at.module === undefined ? [at.param] : ['params', at.module, at.param];

const dataPath = (c: ComponentItem, keys: readonly string[]): ScenePath => [
  'components',
  c.id,
  'data',
  ...keys,
];

export const overridePath = (c: ComponentItem, at: OverrideAt): ScenePath =>
  dataPath(c, keysOf(at));

/** The entity's override of `at` (undefined: it uses the effect's value). */
export function overrideOf(
  c: ComponentItem | undefined,
  at: OverrideAt,
): OverrideValue | undefined {
  let v: unknown = c?.data;
  for (const key of keysOf(at)) v = isObject(v) ? v[key] : undefined;
  return typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string' ? v : undefined;
}

type PathEdit = { path: ScenePath; value?: unknown };

/** `value` at `keys` of the component's data, from the first missing object on. */
function writeAt(c: ComponentItem, keys: readonly string[], value: unknown): PathEdit {
  let box: unknown = c.data;
  let n = 1;
  for (; n < keys.length; n++) {
    box = isObject(box) ? box[keys[n - 1]!] : undefined;
    if (!isObject(box)) break;
  }
  const nested = keys.slice(n).reduceRight<unknown>((v, key) => ({ [key]: v }), value);
  return { path: dataPath(c, keys.slice(0, n)), value: nested };
}

/** `keys` of the component's data removed, with the objects that empties. */
function clearAt(c: ComponentItem, keys: readonly string[]): PathEdit {
  const boxes: unknown[] = [c.data];
  for (const key of keys.slice(0, -1)) {
    const box = boxes.at(-1);
    boxes.push(isObject(box) ? box[key] : undefined);
  }
  let n = keys.length;
  while (n > 1 && isObject(boxes[n - 1]) && Object.keys(boxes[n - 1] as object).length === 1) n--;
  return { path: dataPath(c, keys.slice(0, n)) };
}

/** The overrides of the module that `ats` (params of one module, VO1) belong to. */
function moduleOverrides(c: ComponentItem, ats: readonly OverrideAt[]) {
  const keys = ['params', ats[0]!.module!];
  const params = c.data['params'];
  const own = isObject(params) ? params[keys[1]!] : undefined;
  return { keys, own: isObject(own) ? own : {} };
}

/** The one edit that writes `values` at `ats`: one value, or several params of one module (VO1). */
export function writeOverrideEdit(
  c: ComponentItem,
  ats: readonly OverrideAt[],
  values: readonly OverrideValue[],
): PathEdit {
  if (ats.length === 1) return writeAt(c, keysOf(ats[0]!), values[0]);
  const { keys, own } = moduleOverrides(c, ats);
  return writeAt(c, keys, {
    ...own,
    ...Object.fromEntries(ats.map((at, i) => [at.param, values[i]])),
  });
}

export function clearOverrideEdit(c: ComponentItem, ats: readonly OverrideAt[]): PathEdit {
  if (ats.length === 1) return clearAt(c, keysOf(ats[0]!));
  const { keys, own } = moduleOverrides(c, ats);
  const gone = new Set(ats.map((at) => at.param));
  const rest = Object.entries(own).filter(([param]) => !gone.has(param));
  return rest.length === 0 ? clearAt(c, keys) : writeAt(c, keys, Object.fromEntries(rest));
}

const current = (s: EditorScene, entity: string): ComponentItem | undefined =>
  particlesOf(s.doc.scene.entities.find((e) => e.id === entity));

/** Save the overrides (one undo step); false = refused (reported by scene-edits.ts). */
export function saveOverride(
  s: EditorScene,
  entity: string,
  ats: readonly OverrideAt[],
  values: readonly OverrideValue[],
  label: string,
): boolean {
  const c = current(s, entity);
  if (!c) return false;
  const e = writeOverrideEdit(c, ats, values);
  return setEntityValue(s, entity, e.path, e.value, label);
}

/**
 * Remove the overrides there are at `ats` (one undo step). `only`: the values they must still have
 * (one was edited while something else finished: the newer edit stays).
 */
export function clearOverride(
  s: EditorScene,
  entity: string,
  ats: readonly OverrideAt[],
  label: string,
  only?: readonly (OverrideValue | undefined)[],
): boolean {
  const c = current(s, entity);
  const now = ats.map((at) => overrideOf(c, at));
  if (!c || now.every((v) => v === undefined)) return false;
  if (only !== undefined && now.some((v, i) => v !== only[i])) return false;
  const e = clearOverrideEdit(c, ats);
  return setEntityValue(s, entity, e.path, e.value, label);
}
