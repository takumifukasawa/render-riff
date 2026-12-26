/**
 * M2b-1 (plan f4-materials.md D1 / D2): the `values` of a material file, by param name: the
 * built-in ones (`color` included) and the params its shader declares. `declaration` as in
 * `meshParamProblem`: absent = the material has no shader, null = its shader is not parsed yet.
 */
import { finiteTuple } from './checks';
import {
  materialParamDefaults,
  type MaterialDeclaration,
  type MaterialParamValue,
} from './material-params';
import { meshParamProblem, type DroppedMeshParam, type MeshMaterialValues } from './mesh-material';

/** Why `value` is no value of `name` in a material file, or null. */
export function materialValueProblem(
  name: string,
  value: unknown,
  declaration?: MaterialDeclaration | null,
): string | null {
  if (name !== 'color') return meshParamProblem(name, value, declaration);
  if (!finiteTuple(value, 3)) return 'expected 3 numbers (sRGB r, g, b)';
  // it would be drawn clamped, and shown as it is
  return (value as number[]).some((x) => x < 0 || x > 1)
    ? 'out of range [0, 1] (each channel)'
    : null;
}

/** Every value that does not fit, as `values.<name>: <reason>`. */
export function checkMaterialValues(
  values: Readonly<Record<string, unknown>>,
  declaration?: MaterialDeclaration | null,
): string[] {
  return Object.entries(values).flatMap(([name, value]) => {
    const reason = materialValueProblem(name, value, declaration);
    return reason === null ? [] : [`values.${name}: ${reason}`];
  });
}

/**
 * The material's values for `resolveMeshMaterial`: declared default < `values`. One that does not
 * fit is skipped and pushed to `dropped`. Resolve again when the file or the declaration changes.
 */
export function resolveMaterialValues(
  values: Readonly<Record<string, unknown>>,
  declaration?: MaterialDeclaration | null,
  dropped?: DroppedMeshParam[],
): Partial<MeshMaterialValues> {
  const builtin: Record<string, unknown> = {};
  const user = declaration ? materialParamDefaults(declaration) : undefined;
  for (const [id, value] of Object.entries(values)) {
    const reason = materialValueProblem(id, value, declaration);
    if (reason !== null) dropped?.push({ id, value, reason });
    else if (BUILTIN_NAMES.has(id)) builtin[id] = value;
    else user?.set(id, value as MaterialParamValue);
  }
  return user ? { ...builtin, user } : builtin;
}

/** The values every material has, in the order a file lists them. */
export const BUILTIN_MATERIAL_VALUES = [
  'color',
  'roughness',
  'metallic',
  'emissive',
  'emissiveIntensity',
  'uvScale',
] as const;
const BUILTIN_NAMES: ReadonlySet<string> = new Set(BUILTIN_MATERIAL_VALUES);
