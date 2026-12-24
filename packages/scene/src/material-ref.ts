/**
 * M2b-1 (plan f4-materials.md D2): a mesh's reference to a material file, `mesh.data.material`,
 * and which material files a scene needs. The scene never looks at the files: whether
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
} from './types';

export const isMaterialId = (v: unknown): v is string => isId(v) && MATERIAL_ID_RE.test(v);

/** Why `d.material` of a `mesh` component is no material id, or null (absent is fine). */
export function meshMaterialRefProblem(d: Record<string, unknown>): string | null {
  return d['material'] === undefined || isMaterialId(d['material'])
    ? null
    : 'material must be a material id: the <id> of materials/<id>.material.json (letters, digits, _ and -)';
}

/** The material `data` (a `mesh` component's) is drawn with: its own, else `default`. */
export const meshMaterialId = (data: Pick<MeshData, 'material'>): string =>
  data.material ?? DEFAULT_MATERIAL_ID;

const meshDataOf = (e: Entity): MeshData | undefined => {
  const c = primaryComponent(e);
  return c?.type === 'mesh' ? (c.data as MeshData) : undefined;
};

/** The material a `mesh` primary names (undefined: none, or another entity). */
export const meshMaterialRefOf = (e: Entity): string | undefined => meshDataOf(e)?.material;

/** The material a `mesh` primary is drawn with (undefined: another entity). */
export const materialIdOfEntity = (e: Entity): string | undefined => {
  const data = meshDataOf(e);
  return data && meshMaterialId(data);
};

/**
 * The ids of the material files `entities` need, each once, in entity order: the named ones, and
 * `default` when a mesh names none. A mesh that is off counts (switching it on needs no load).
 */
export function sceneMaterialIds(entities: readonly Entity[]): string[] {
  const ids = new Set<string>();
  for (const e of entities) {
    const data = meshDataOf(e);
    if (data) ids.add(meshMaterialId(data));
  }
  return [...ids];
}

/** The `mesh` entities of `entities` drawn with material `id`: they name it, or none (`default`). */
export const meshesOfMaterial = (entities: readonly Entity[], id: string): Entity[] =>
  entities.filter((e) => {
    const data = meshDataOf(e);
    return data !== undefined && meshMaterialId(data) === id;
  });

/**
 * More distinct material files named by `entities` (valid entities) than `MAX_MATERIAL_FILES`, or
 * null. Checked like `sdfMapFilesProblem`: with a whole layer, and on a `set` that changes one.
 */
export function materialFilesProblem(entities: readonly Entity[]): string | null {
  const ids = new Set<string>();
  for (const e of entities) {
    const id = meshMaterialRefOf(e);
    if (id === undefined || id === DEFAULT_MATERIAL_ID) continue;
    ids.add(id);
    if (ids.size > MAX_MATERIAL_FILES)
      return `entity ${e.id}: too many material files (limit ${MAX_MATERIAL_FILES} distinct files per scene)`;
  }
  return null;
}
