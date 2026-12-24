/**
 * M1b (plan f4-materials.md D2): the material values of a mesh entity. The built-in material's four
 * values are `color` (stored as `mesh.data.color`), `roughness`, `metallic` and `emissive` (stored
 * in `mesh.data.params`). `resolveMeshMaterial` is the one place that decides what a mesh is drawn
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
  materialParamDefault,
  materialParamDefaults,
  materialParamProblem,
  type MaterialDeclaration,
  type MaterialParam,
  type MaterialParamValue,
  type MaterialUserValues,
} from './material-params';
import { meshMaterialId } from './material-ref';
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
  /** M2b-1: every declared param of the material's shader (absent: it has none, or not known yet). */
  user?: MaterialUserValues;
};

/** Colour of a mesh that has none of its own (sRGB-authored, light grey). */
export const DEFAULT_CUBE_COLOR: Rgb = [0.8, 0.8, 0.8];

/** The built-in material (the same numbers as the `surface()` template's defaults). */
export const BUILTIN_MESH_MATERIAL: Readonly<MeshMaterialValues> = {
  color: DEFAULT_CUBE_COLOR,
  roughness: 0.5,
  metallic: 0,
  emissive: [0, 0, 0],
};

/** The built-in values an entity overrides in `mesh.data.params`. */
export type BuiltinMeshParam = 'roughness' | 'metallic' | 'emissive';

const isBuiltinMeshParam = (name: string): name is BuiltinMeshParam =>
  name === 'roughness' || name === 'metallic' || name === 'emissive';

/** An entity value the material does not take. `reason` never holds the value (it may animate). */
export type DroppedMeshParam = { id: string; value: unknown; reason: string };

const unitProblem = (v: unknown): string | null =>
  typeof v !== 'number' || !Number.isFinite(v)
    ? 'expected a number'
    : v < 0 || v > 1
      ? 'out of range [0, 1]'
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
      return unitProblem(value);
    case 'emissive':
      if (!finiteTuple(value, 3)) return 'expected 3 numbers (linear r, g, b)';
      return (value as number[]).some((x) => x < 0) ? 'out of range (each channel >= 0)' : null;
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
  readonly of: (id: string) => MaterialAnswer;
};

type Materials = Pick<SceneRegistry, 'materials'>;
type Item = Pick<ComponentItem, 'type' | 'data'>;

const answerOf = (data: JsonObject, r: Materials): MaterialAnswer | undefined =>
  r.materials?.of(meshMaterialId(data));

/** The material value the data field `keys` of a mesh is about (null: none). */
const valueNameOf = (type: string, keys: readonly string[]): string | null =>
  type !== 'mesh'
    ? null
    : keys.length === 1 && keys[0] === 'color'
      ? 'color'
      : keys.length === 2 && keys[0] === 'params' && keys[1] !== 'color'
        ? keys[1]!
        : null;

/**
 * M2b-3: the declared param the data field `keys` (`['params', '<param>']`) of a mesh is a value
 * of; undefined for a built-in value, another component, or while the declaration is not known.
 */
export function declaredMeshParam(
  item: Item,
  keys: readonly string[],
  registry: Materials = sceneRegistry,
): MaterialParam | undefined {
  const name = valueNameOf(item.type, keys);
  if (name === null || name === 'color' || isBuiltinMeshParam(name)) return undefined;
  return answerOf(item.data, registry)?.declaration?.params.find((p) => p.name === name);
}

/**
 * M1c: the value the data field `keys` (`['color']`, `['params', '<param>']`) of a component has
 * when the entity stores none: its material's (M2b-3: file value over declared default), for a
 * `mesh`; undefined for any other component or an unknown param. The timeline composes over it and
 * the editor shows it. Read it, do not write it.
 */
export function unstoredDataValue(
  item: Item,
  keys: readonly string[],
  registry: Materials = sceneRegistry,
): MaterialParamValue | undefined {
  const name = valueNameOf(item.type, keys);
  if (name === null) return undefined;
  const material = answerOf(item.data, registry);
  if (name === 'color' || isBuiltinMeshParam(name))
    return material?.values?.[name] ?? BUILTIN_MESH_MATERIAL[name];
  const p = material?.declaration?.params.find((x) => x.name === name);
  return p && (material!.values?.user?.get(name) ?? materialParamDefault(p));
}

/**
 * M2b-3: what a curve's number becomes as a value of the data field `keys`. An `int` param is
 * rounded to the nearest integer: the material refuses a fraction (`materialParamProblem`), so the
 * mesh would show the material's own value between two keys, and the shader's `int()` cuts
 * 2.999 to 2. The range is not clamped.
 */
export const curveDataValue = (
  item: Item,
  keys: readonly string[],
  value: number,
  registry: Materials = sceneRegistry,
): number =>
  item.type === 'mesh' && declaredMeshParam(item, keys, registry)?.type === 'int'
    ? Math.round(value)
    : value;

/**
 * M1c: the data a script write to `item` is checked against. A `mesh` has every value of its
 * material here, stored or not, so a value is checked against the shape the material takes and an
 * absent `params` is an empty group. For the check only: never written to a scene or a patch.
 */
export function writableData(item: Item, registry: Materials = sceneRegistry): JsonObject {
  const { data } = item;
  if (item.type !== 'mesh' || (data['params'] !== undefined && !isPlainObject(data['params'])))
    return data;
  const { color, ...builtin } = BUILTIN_MESH_MATERIAL;
  const declaration = answerOf(data, registry)?.declaration;
  return {
    color,
    ...data,
    params: {
      ...builtin,
      ...(data['params'] as JsonObject | undefined),
      ...(declaration ? Object.fromEntries(materialParamDefaults(declaration)) : {}),
    },
  } as JsonObject;
}

/** Why `d[key]` (the `params` of a `mesh` component) is malformed (shape only), or null. */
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
