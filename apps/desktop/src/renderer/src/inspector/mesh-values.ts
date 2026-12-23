/**
 * M1b: where a mesh's own material values live in its component data (`color`, `params.<name>`) and
 * the edits that write or remove one. A scene `set` creates no objects, so the first param is
 * written with its `params` object, and removing the last one removes the object. Pure.
 */
import { isPlainObject, type BuiltinMeshParam, type JsonObject } from '@render-riff/scene';

export type MeshValueKey = 'color' | BuiltinMeshParam;

/** The entity's own value (undefined: the material's is used). */
export function storedMeshValue(data: JsonObject, name: MeshValueKey): unknown {
  if (name === 'color') return data['color'];
  const params = data['params'];
  return isPlainObject(params) ? params[name] : undefined;
}

/** An edit of param `name`: the data keys to set, and what to set there for a value. */
export function meshParamEdit(
  data: JsonObject,
  name: BuiltinMeshParam,
): { keys: string[]; wrap: (value: unknown) => unknown } {
  return isPlainObject(data['params'])
    ? { keys: ['params', name], wrap: (v) => v }
    : { keys: ['params'], wrap: (v) => ({ [name]: v }) };
}

/** The edit that removes the own value (value absent = remove the key); null: there is none. */
export function clearMeshValueEdit(
  data: JsonObject,
  name: MeshValueKey,
): { keys: string[]; value?: undefined } | null {
  if (storedMeshValue(data, name) === undefined) return null;
  if (name === 'color') return { keys: ['color'] };
  return {
    keys: Object.keys(data['params'] as object).length === 1 ? ['params'] : ['params', name],
  };
}
