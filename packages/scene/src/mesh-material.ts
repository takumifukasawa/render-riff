/**
 * M1b (plan f4-materials.md D2): the material values of a mesh or
 * (M4S) SDF entity. The built-in material's
 * values are `color` (stored as `mesh.data.color`), `roughness`, `metallic`, `emissive`,
 * `emissiveIntensity` and `uvScale` (stored in `mesh.data.params`). `resolveMeshMaterial` is the one place that decides what a mesh is drawn
 * with: built-in default < the material's values (material files: M2b) < the entity's own values. The
 * instance packer, the Inspector and the timeline read it.
 *
 * An entity value that does not fit (unknown name, wrong type, out of range) is skipped and
 * reported, never removed from the scene. The scene's own check (`meshParamsProblem`) looks at the
 * shape only: a material may declare more params (M2b-1: `declaration`, known once its shader is
 * parsed).
 */
import { finiteTuple, isId, isPlainObject } from './checks';
import {
  clampFinite,
  materialParamDefault,
  materialParamDefaults,
  materialParamProblem,
  nearestParamNumber,
  type MaterialDeclaration,
  type MaterialParam,
  type MaterialParamValue,
  type MaterialUserValues,
} from './material-params';
import { materialIdOf, takesMaterial } from './material-ref';
import { sceneRegistry, type SceneRegistry } from './registry';
import type { ComponentItem, JsonObject, MeshData } from './types';

type Rgb = [number, number, number];

/** What a mesh is drawn with. */
export type MeshMaterialValues = {
  /** sRGB-authored 0..1 (as `MeshData.color`); renderers linearise it. */
  color: Rgb;
  /** 0..1. */
  roughness: number;
  /** 0..1. */
  metallic: number;
  /** Linear HDR colour (>= 0, may be above 1), added to the lit colour. */
  emissive: Rgb;
  /** M3d: 0..`MAX_EMISSIVE_INTENSITY`, times `emissive`: the one number a MIDI knob can drive. */
  emissiveIntensity: number;
  /** M4T: how often the textures repeat along u and v (a negative number mirrors them). */
  uvScale: [number, number];
  /** M2b-1: every declared param of the material's shader (absent: it has none, or not known yet). */
  user?: MaterialUserValues;
};

/** Colour of a mesh that has none of its own (sRGB-authored, light grey). */
export const DEFAULT_CUBE_COLOR: Rgb = [0.8, 0.8, 0.8];

/** T416: colour of an SDF object with neither a colour of its own nor a material. */
export const DEFAULT_SDF_COLOR: Rgb = [0.85, 0.55, 0.3];

/** The built-in material (the same numbers as the `surface()` template's defaults). */
export const BUILTIN_MESH_MATERIAL: Readonly<MeshMaterialValues> = {
  color: DEFAULT_CUBE_COLOR,
  roughness: 0.5,
  metallic: 0,
  emissive: [0, 0, 0],
  emissiveIntensity: 1,
  uvScale: [1, 1],
};

export const MAX_EMISSIVE_INTENSITY = 10;

/** The built-in values an entity overrides in `mesh.data.params`. */
export type BuiltinMeshParam =
  'roughness' | 'metallic' | 'emissive' | 'emissiveIntensity' | 'uvScale';

const isBuiltinMeshParam = (name: string): name is BuiltinMeshParam =>
  name === 'roughness' ||
  name === 'metallic' ||
  name === 'emissive' ||
  name === 'emissiveIntensity' ||
  name === 'uvScale';

/** An entity value the material does not take. `reason` never holds the value (it may animate). */
export type DroppedMeshParam = { id: string; value: unknown; reason: string };

/** The highest number a built-in value takes (the lowest is 0, but for `uvScale`: any). */
const maxOf = (name: BuiltinMeshParam | 'color'): number =>
  name === 'emissive' || name === 'uvScale'
    ? Infinity
    : name === 'emissiveIntensity'
      ? MAX_EMISSIVE_INTENSITY
      : 1;

const numberProblem = (v: unknown, max: number): string | null =>
  typeof v !== 'number' || !Number.isFinite(v)
    ? 'expected a number'
    : v < 0 || v > max
      ? `out of range [0, ${max}]`
      : null;

/**
 * Why `value` is no value of the param `name`, or null. `declaration` = the params of the
 * material's shader: absent = it has none, null = not known yet (a user param is not judged).
 */
export function meshParamProblem(
  name: string,
  value: unknown,
  declaration?: MaterialDeclaration | null,
): string | null {
  switch (name) {
    case 'roughness':
    case 'metallic':
    case 'emissiveIntensity':
      return numberProblem(value, maxOf(name));
    case 'emissive':
      if (!finiteTuple(value, 3)) return 'expected 3 numbers (linear r, g, b)';
      return (value as number[]).some((x) => x < 0) ? 'out of range (each channel >= 0)' : null;
    case 'uvScale':
      return finiteTuple(value, 2) ? null : 'expected 2 numbers (repeats along u, v)';
    case 'color':
      return "the colour is the mesh's own field `color`, not a param";
    default: {
      if (declaration === null) return null;
      const param = declaration?.params.find((p) => p.name === name);
      return param ? materialParamProblem(param, value) : 'the material has no such param';
    }
  }
}

/**
 * The values `data` (a `mesh` component's) is drawn with. `material` = its material's values (absent:
 * the built-in ones; `resolveMaterialValues` with the same `declaration`). `dropped` collects the
 * entity's values that do not fit. The result may share arrays and `user` with its inputs: read
 * it, do not write it.
 */
export function resolveMeshMaterial(
  data: Pick<MeshData, 'color' | 'params'>,
  material?: Partial<MeshMaterialValues> | null,
  dropped?: DroppedMeshParam[],
  declaration?: MaterialDeclaration | null,
): MeshMaterialValues {
  const out: MeshMaterialValues = { ...BUILTIN_MESH_MATERIAL, ...material };
  if (declaration && !out.user) out.user = materialParamDefaults(declaration);
  let own: Map<string, MaterialParamValue> | undefined;
  if (finiteTuple(data.color, 3)) out.color = data.color as Rgb;
  const params: unknown = data.params;
  if (!isPlainObject(params)) return out;
  for (const id in params) {
    const value = params[id];
    const reason = meshParamProblem(id, value, declaration);
    if (reason !== null) dropped?.push({ id, value, reason });
    else if (isBuiltinMeshParam(id)) (out as Record<string, unknown>)[id] = value;
    else if (declaration)
      out.user = (own ??= new Map(out.user)).set(id, value as MaterialParamValue);
  }
  return out;
}

/** One material as the meshes that name it get it. */
export type MaterialAnswer = {
  /** Its values (`resolveMaterialValues`); null = the built-in ones. */
  readonly values: Partial<MeshMaterialValues> | null;
  /** The params its shader declares: undefined = it has no shader, null = not known yet. */
  readonly declaration: MaterialDeclaration | null | undefined;
};

/**
 * M2b-3: the project's materials by id, as the window that knows them answers
 * (`SceneRegistry.materials`). This package never reads a material file.
 */
export type MaterialLookup = {
  /** Changes when any answer of `of` may have changed. */
  readonly revision: () => number;
  /**
   * F4R: changes when a declaration may have changed, not with values alone. A timeline's binding is
   * made from the declarations; the values are read when it composes.
   */
  readonly declarations: () => number;
  readonly of: (id: string) => MaterialAnswer;
};

type Materials = Pick<SceneRegistry, 'materials'>;
type Item = Pick<ComponentItem, 'type' | 'data'>;

/** M4S: what an SDF object without a material is drawn with (its map's `surface()` starts from it). */
const NO_MATERIAL: MaterialAnswer = {
  values: { color: DEFAULT_SDF_COLOR },
  declaration: undefined,
};

/**
 * The material a mesh or SDF component is drawn with, as `of` answers it (undefined: another
 * component). An SDF object without one is drawn with the built-in values in its own colour.
 */
export function materialAnswerOf<T extends MaterialAnswer>(
  item: { readonly type: string; readonly data: object },
  of: ((id: string) => T) | undefined,
): T | MaterialAnswer | undefined {
  if (!takesMaterial(item.type)) return undefined;
  const id = materialIdOf(item.type, item.data);
  return id === undefined ? NO_MATERIAL : of?.(id);
}

const answerOf = (item: Item, r: Materials): MaterialAnswer | undefined =>
  materialAnswerOf(item, r.materials?.of);

/** The material value the data field `keys` of a mesh or an SDF object is about (null: none). */
const valueNameOf = (type: string, keys: readonly string[]): string | null =>
  !takesMaterial(type)
    ? null
    : keys.length === 1 && keys[0] === 'color'
      ? 'color'
      : keys.length === 2 && keys[0] === 'params' && keys[1] !== 'color'
        ? keys[1]!
        : null;

/**
 * M2b-3: the declared param the data field `keys` (`['params', '<param>']`) of a mesh or an
 * SDF object is a value of; undefined for a built-in value, another component, or while the declaration is not known.
 */
export function declaredMaterialParam(
  item: Item,
  keys: readonly string[],
  registry: Materials = sceneRegistry,
): MaterialParam | undefined {
  const name = valueNameOf(item.type, keys);
  if (name === null || name === 'color' || isBuiltinMeshParam(name)) return undefined;
  return answerOf(item, registry)?.declaration?.params.find((p) => p.name === name);
}

/**
 * M1c: the value the data field `keys` (`['color']`, `['params', '<param>']`) of a component has
 * when the entity stores none: its material's (M2b-3: file value over declared default), for a
 * `mesh` or an `sdf`; undefined for any other component or an unknown param. The timeline composes over it and
 * the editor shows it. Read it, do not write it.
 */
export function unstoredDataValue(
  item: Item,
  keys: readonly string[],
  registry: Materials = sceneRegistry,
): MaterialParamValue | undefined {
  const name = valueNameOf(item.type, keys);
  if (name === null) return undefined;
  const material = answerOf(item, registry);
  if (name === 'color' || isBuiltinMeshParam(name))
    return material?.values?.[name] ?? BUILTIN_MESH_MATERIAL[name];
  const p = material?.declaration?.params.find((x) => x.name === name);
  return p && (material!.values?.user?.get(name) ?? materialParamDefault(p));
}

/** The value at `keys` under a component's data (undefined: none). */
function dataAt(data: JsonObject, keys: readonly string[]): unknown {
  let cur: unknown = data;
  for (const k of keys) {
    if (!isPlainObject(cur) || !Object.prototype.hasOwnProperty.call(cur, k)) return undefined;
    cur = cur[k];
  }
  return cur;
}

/**
 * F4R: the value the data field `keys` of a component shows without a timeline: the one in its data,
 * else `unstoredDataValue`. An entity may still store a value for a material it had before: one that
 * its material does not take now is not drawn, so it is no base or shape for a curve either.
 */
export function shownDataValue(
  item: Item,
  keys: readonly string[],
  registry: Materials = sceneRegistry,
): unknown {
  const stored = dataAt(item.data, keys);
  if (stored === undefined || stored === null) return unstoredDataValue(item, keys, registry);
  const name = valueNameOf(item.type, keys);
  if (name === null) return stored;
  const fits =
    name === 'color'
      ? finiteTuple(stored, 3)
      : meshParamProblem(name, stored, declarationOf(item, registry)) === null;
  return fits ? stored : unstoredDataValue(item, keys, registry);
}

/** As in `meshParamProblem`: a window without materials knows no declaration. */
const declarationOf = (item: Item, r: Materials): MaterialAnswer['declaration'] => {
  const a = answerOf(item, r);
  return a ? a.declaration : null;
};

/**
 * F4R: what a value a timeline or a script writes to the data field `keys` becomes: every number in
 * the range the entity's material takes there now, each channel by itself (`int`: the nearest whole
 * one). A stored value out of range is refused (the mesh shows the material's own), which in a
 * moving value would be a jump. Anything else is `value` itself: a bad shape, NaN, another field.
 */
export function drivenDataValue(
  item: Item,
  keys: readonly string[],
  value: unknown,
  registry: Materials = sceneRegistry,
): unknown {
  const name = valueNameOf(item.type, keys);
  if (name === null || (typeof value !== 'number' && !Array.isArray(value))) return value;
  if (name === 'color' || isBuiltinMeshParam(name)) {
    const hi = maxOf(name);
    const lo = name === 'uvScale' ? -Infinity : 0;
    return mapNumbers(value, (v) => clampFinite(v, lo, hi));
  }
  const p = declaredMaterialParam(item, keys, registry);
  return p && p.type !== 'bool' ? mapNumbers(value, (v) => nearestParamNumber(p, v)) : value;
}

/** `value` with `f` of its number(s); the same array when none changes. */
function mapNumbers(value: number | readonly unknown[], f: (v: number) => number): unknown {
  if (typeof value === 'number') return f(value);
  let out: unknown[] | null = null;
  for (let i = 0; i < value.length; i++) {
    const v = value[i];
    if (typeof v !== 'number') continue;
    const next = f(v);
    if (next !== v && !Number.isNaN(v)) (out ??= value.slice())[i] = next;
  }
  return out ?? value;
}

/**
 * F4R: the data of `item` with the script values `patch` merged in: those of its material in
 * range (`drivenDataValue`). `item.data` and its `params` are the merge's own copies: changed here.
 */
export function drivenMaterialData(
  item: Item,
  patch: JsonObject,
  registry: Materials = sceneRegistry,
): JsonObject {
  const { data } = item;
  if (!takesMaterial(item.type)) return data;
  if (patch['color'] !== undefined)
    data['color'] = drivenDataValue(item, ['color'], data['color'], registry) as never;
  const { params } = patch;
  const own = data['params'];
  if (isPlainObject(params) && isPlainObject(own))
    for (const name in params)
      if (Object.prototype.hasOwnProperty.call(own, name))
        own[name] = drivenDataValue(item, ['params', name], own[name], registry);
  return data;
}

/**
 * M1c: the data a script write to `item` is checked against. A `mesh` or `sdf` has the built-in values of its
 * material here, stored or not, so those have a shape and an absent `params` is an empty group.
 * F4R: a param of the material's shader has none here: its declaration may change while a script
 * writes it, and a refused write ends the script. The renderer drops a value that does not fit and
 * says so once, as for a param that is not declared. For the check only: never written to a scene
 * or a patch.
 */
export function writableData(item: Item): JsonObject {
  const { data } = item;
  if (!takesMaterial(item.type) || (data['params'] !== undefined && !isPlainObject(data['params'])))
    return data;
  const { color, ...params } = BUILTIN_MESH_MATERIAL;
  return { color, ...data, params } as JsonObject;
}

/** Why `d[key]` (the `params` of a component with a material) is malformed (shape only), or null. */
export function meshParamsProblem(d: Record<string, unknown>, key = 'params'): string | null {
  const params = d[key];
  if (params === undefined) return null;
  if (!isPlainObject(params)) return `${key} must be an object {"<param>": value}`;
  for (const [name, v] of Object.entries(params)) {
    // a key becomes one segment of a dotted scene path
    if (!isId(name) || name.includes('.'))
      return `${key}: key ${JSON.stringify(name)} is not a param name`;
    const ok =
      typeof v === 'boolean' ||
      Number.isFinite(v) ||
      (Array.isArray(v) && v.length > 0 && v.every((x) => Number.isFinite(x)));
    if (!ok)
      return `${key}.${name} must be a finite number, an array of finite numbers or a boolean`;
  }
  return null;
}
