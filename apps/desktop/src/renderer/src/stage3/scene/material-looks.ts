/**
 * M2F / M4S: while the new material of a mesh or an SDF object is still being read or compiled
 * (`waiting`) the object keeps the look it had: the material it was drawn with and the values the
 * entity stored then, never the new ones in the old shader's record. An object without a look yet is
 * drawn with what the new material answers meanwhile (the built-in look). Pure.
 */
import type { MeshMaterialSource } from './mesh-material-source';

/** Changed in place: a build allocates one for a new object only. */
export type MaterialLook<D> = {
  /** The last material that was there (not `waiting`; undefined: an SDF object without one). */
  material: string | undefined;
  /** The data it was drawn with. */
  data: D;
  /** The build that saw the object last. */
  build: number;
};

/** What each object of the last build is drawn with, by entity id. */
export type MaterialLooks<D> = Map<string, MaterialLook<D>>;

/** The look object `id` keeps because its new material is on its way, else null (`data` is its look). */
export function keptLook<D>(
  looks: MaterialLooks<D>,
  build: number,
  id: string,
  material: string | undefined,
  data: D,
  materials: Pick<MeshMaterialSource, 'waiting'>,
): MaterialLook<D> | null {
  const look = looks.get(id);
  if (look) look.build = build;
  if (material !== undefined && materials.waiting(material))
    return look && look.material !== material ? look : null;
  if (look) {
    look.material = material;
    look.data = data;
  } else looks.set(id, { material, data, build });
  return null;
}

/** Forget the objects build `build` did not see. */
export function dropOldLooks<D>(looks: MaterialLooks<D>, build: number): void {
  for (const [id, look] of looks) if (look.build !== build) looks.delete(id);
}
