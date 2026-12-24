/**
 * M1b: where a mesh's own material values live in its component data (`color`, `params.<name>`), the
 * edits that write or remove one, and (M2b-3) which rows its material's declared params get. A scene `set` creates no objects, so the first param is
 * written with its `params` object, and removing the last one removes the object. Pure.
 */
import {
  BUILTIN_MATERIAL_VALUES,
  isPlainObject,
  meshMaterialId,
  type JsonObject,
  type MaterialAnswer,
  type MaterialParam,
  type SceneRegistry,
} from '@render-riff/scene';

/** The material of a mesh with this data, as the window knows it (undefined: it knows none). */
export const materialOfMesh = (
  data: JsonObject,
  registry: SceneRegistry,
): MaterialAnswer | undefined => registry.materials?.of(meshMaterialId(data));

const PARAM_ROW = 'mesh-param-';
export const meshParamRowKey = (name: string): string => `${PARAM_ROW}${name}`;
/** The param of a declared param's row (null: another row). */
export const meshParamOfRow = (key: string): string | null =>
  key.startsWith(PARAM_ROW) ? key.slice(PARAM_ROW.length) : null;

/**
 * The params that get a row besides the built-in ones: the declared ones in their order, then those
 * the entity stores and the material does not declare (or is not known to).
 */
export function meshParamNames(data: JsonObject, registry: SceneRegistry): string[] {
  const names = new Set(materialOfMesh(data, registry)?.declaration?.params.map((p) => p.name));
  if (isPlainObject(data['params']))
    for (const name of Object.keys(data['params'])) names.add(name);
  for (const name of BUILTIN_MATERIAL_VALUES) names.delete(name);
  return [...names];
}

const isVector = (p: MaterialParam): boolean => p.type !== 'bool' && p.size > 1;

/** A row's tooltip: what the param is, its unit and range. */
export function meshParamTip(p: MaterialParam): string {
  const range =
    p.min === null && p.max === null
      ? ''
      : `Range ${p.min ?? '-inf'} to ${p.max ?? 'inf'}${isVector(p) ? ' for each number' : ''}`;
  return [p.doc || p.name, p.unit === null ? '' : `Unit: ${p.unit}`, range]
    .filter(Boolean)
    .join('\n');
}

/** The entity's own value (undefined: the material's is used). */
export function storedMeshValue(data: JsonObject, name: string): unknown {
  if (name === 'color') return data['color'];
  const params = data['params'];
  return isPlainObject(params) && Object.prototype.hasOwnProperty.call(params, name)
    ? params[name]
    : undefined;
}

/** An edit of param `name`: the data keys to set, and what to set there for a value. */
export function meshParamEdit(
  data: JsonObject,
  name: string,
): { keys: string[]; wrap: (value: unknown) => unknown } {
  return isPlainObject(data['params'])
    ? { keys: ['params', name], wrap: (v) => v }
    : { keys: ['params'], wrap: (v) => ({ [name]: v }) };
}

/** The edit that removes the own value (value absent = remove the key); null: there is none. */
export function clearMeshValueEdit(
  data: JsonObject,
  name: string,
): { keys: string[]; value?: undefined } | null {
  if (storedMeshValue(data, name) === undefined) return null;
  if (name === 'color') return { keys: ['color'] };
  return {
    keys: Object.keys(data['params'] as object).length === 1 ? ['params'] : ['params', name],
  };
}
