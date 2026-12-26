/**
 * M2b-1 (plan f4-materials.md D2): the reference of a mesh or an SDF object (M4S) to a material
 * file, `data.material`, and which material files a scene needs. The two differ in one thing: a
 * mesh that names none is drawn with `default`, an SDF object that names none has no material (its
 * own colour and its map file's `surface()`). The scene never looks at the files: whether
 * `materials/default.material.json` (or any other) exists is the app's business.
 */
import { isId } from './checks';
import { primaryComponent } from './role';
import {
  DEFAULT_MATERIAL_ID,
  MATERIAL_ID_RE,
  MAX_MATERIAL_FILES,
  type Entity,
  type MeshData,
  type SdfData,
} from './types';

export const isMaterialId = (v: unknown): v is string => isId(v) && MATERIAL_ID_RE.test(v);

/** Why `d.material` of a component is no material id, or null (absent is fine). */
export function materialRefProblem(d: Record<string, unknown>): string | null {
  return d['material'] === undefined || isMaterialId(d['material'])
    ? null
    : 'material must be a material id: the <id> of materials/<id>.material.json (letters, digits, _ and -)';
}

/** The component types that take a material. */
export type MaterialUserType = 'mesh' | 'sdf';
export const takesMaterial = (type: string): type is MaterialUserType =>
  type === 'mesh' || type === 'sdf';

/**
 * The material a component of `type` with `data` is drawn with: its own; without one `default` for
 * a mesh, and none (undefined) for an SDF object. Undefined for any other type.
 */
export function materialIdOf<T extends string>(
  type: T,
  data: object,
): T extends 'mesh' ? string : string | undefined;
export function materialIdOf(type: string, data: object): string | undefined {
  if (!takesMaterial(type)) return undefined;
  const { material } = data as Pick<MeshData, 'material'>;
  return material ?? (type === 'mesh' ? DEFAULT_MATERIAL_ID : undefined);
}

const materialUserOf = (
  e: Entity,
): { type: MaterialUserType; data: MeshData | SdfData } | undefined => {
  const c = primaryComponent(e);
  return c && takesMaterial(c.type)
    ? { type: c.type, data: c.data as MeshData | SdfData }
    : undefined;
};

/** The material a mesh or SDF primary names (undefined: none, or another entity). */
export const materialRefOf = (e: Entity): string | undefined => materialUserOf(e)?.data.material;

/** The material a mesh or SDF primary is drawn with (undefined: none, or another entity). */
export const materialIdOfEntity = (e: Entity): string | undefined => {
  const c = materialUserOf(e);
  return c && materialIdOf(c.type, c.data);
};

/**
 * The ids of the material files `entities` need, each once, in entity order: the named ones, and
 * `default` when a mesh names none. One that is off counts (switching it on needs no load).
 */
export function sceneMaterialIds(entities: readonly Entity[]): string[] {
  const ids = new Set<string>();
  for (const e of entities) {
    const id = materialIdOfEntity(e);
    if (id !== undefined) ids.add(id);
  }
  return [...ids];
}

/** The entities drawn with material `id`: they name it, or (`default`) are meshes that name none. */
export const entitiesOfMaterial = (entities: readonly Entity[], id: string): Entity[] =>
  entities.filter((e) => materialIdOfEntity(e) === id);

/**
 * More distinct material files named by `entities` (valid entities) than `MAX_MATERIAL_FILES`, or
 * null. Checked like `sdfMapFilesProblem`: with a whole layer, and on a `set` that changes one.
 */
export function materialFilesProblem(entities: readonly Entity[]): string | null {
  const ids = new Set<string>();
  for (const e of entities) {
    const id = materialRefOf(e);
    if (id === undefined || id === DEFAULT_MATERIAL_ID) continue;
    ids.add(id);
    if (ids.size > MAX_MATERIAL_FILES)
      return `entity ${e.id}: too many material files (limit ${MAX_MATERIAL_FILES} distinct files per scene)`;
  }
  return null;
}
