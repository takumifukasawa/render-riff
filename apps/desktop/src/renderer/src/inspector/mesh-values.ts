/**
 * M1b: where a mesh's own material values live in its component data (`color`, `params.<name>`), the
 * edits that write or remove one, (M2b-3) which rows its material's declared params get, and (M3e2)
 * which of those are colours, for the material screen too. A scene `set` creates no objects, so the first param is
 * written with its `params` object, and removing the last one removes the object. Pure.
 */
import {
  BUILTIN_MATERIAL_VALUES,
  isPlainObject,
  materialAnswerOf,
  type JsonObject,
  type MaterialAnswer,
  type MaterialParam,
  type SceneRegistry,
} from '@render-riff/scene';

/**
 * The material of a mesh (or, M4S, an SDF object: `type`) with this data, as the window knows it
 * (undefined: it knows none).
 */
export const materialOfMesh = (
  data: JsonObject,
  registry: SceneRegistry,
  type = 'mesh',
): MaterialAnswer | undefined => materialAnswerOf({ type, data }, registry.materials?.of);

const PARAM_ROW = 'mesh-param-';
export const meshParamRowKey = (name: string): string => `${PARAM_ROW}${name}`;
/** The param of a declared param's row (null: another row). */
export const meshParamOfRow = (key: string): string | null =>
  key.startsWith(PARAM_ROW) ? key.slice(PARAM_ROW.length) : null;

/**
 * The params that get a row besides the built-in ones: the declared ones in their order, then those
 * the entity stores and the material does not declare (or is not known to).
 */
export function meshParamNames(data: JsonObject, registry: SceneRegistry, type = 'mesh'): string[] {
  const names = new Set(
    materialOfMesh(data, registry, type)?.declaration?.params.map((p) => p.name),
  );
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

/** The ends of the param's range as its number field takes them: whole numbers for an `int`. */
export function fieldRange(p: MaterialParam): { min?: number; max?: number } {
  const end = (v: number | null, whole: (v: number) => number) =>
    v === null ? undefined : p.type === 'int' ? whole(v) : v;
  return { min: end(p.min, Math.ceil), max: end(p.max, Math.floor) };
}

/**
 * M3e2: a declared param edited as a colour (hex + scale, linear values): the vec3 marked
 * `"ui": "color"`. The field writes channels from 0 to 1 at scale 1, so a range that begins above or
 * below 0, or ends below 1, keeps the three number fields.
 */
export const isColourParam = (p: Pick<MaterialParam, 'ui' | 'min' | 'max'>): boolean =>
  p.ui === 'color' && (p.min ?? 0) === 0 && (p.max ?? 1) >= 1;

/** The colour the field gives, inside the param's range (the field rounds to 6 decimals). */
export const fitColour = (p: MaterialParam | undefined, rgb: readonly number[]): number[] =>
  rgb.map((v) => Math.min(p?.max ?? Infinity, v));

/** M3e2: the words that tell Emissive's own scale and the value Emissive Intensity apart. */
export const EMISSIVE_TIP =
  'Light the surface gives off (linear). The number beside the hex is part of this colour';
export const EMISSIVE_INTENSITY_TIP =
  'Multiplies Emissive, 0 to 10. A value of its own: a MIDI knob or a curve can drive it';
export const EMISSIVE_SCALE = {
  label: 'Emissive colour scale',
  tip: 'Scale of the Emissive colour, stored in its r g b (above 1 = HDR). The Emissive Intensity row multiplies the result',
};
/** UV Scale, for the entity's row and the material screen. */
export const UV_SCALE_TIP =
  'How often the textures repeat along u and v (2 = twice, negative = mirrored)';
export const UV_NAMES = ['u', 'v'] as const;
export const UV_SCALE_FIELD = { step: 0.01, precision: 3 } as const;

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
