/**
 * F4R: the material ids of the scene the output DRAWS (`scripts.view`: what scripts and timelines
 * write on top of the authored scene, and the runtime layer). A script may name a material nothing
 * else uses; the running materials (material-files.ts) read what is named here.
 *
 * The view gets a new revision in every frame a script moves something, so the scan runs per
 * frame: it allocates nothing while the ids stay the same. The ids keep the order they came in: a
 * material over the cap (`MAX_MATERIAL_FILES`) never pushes out one that is drawn.
 * Plain data + functions.
 */
import { materialIdOfEntity, type Scene } from '@render-riff/scene';

/** What a scan reads (the effective scene mirror). */
export type DrawnScene = {
  readonly scene: Scene;
  readonly runtime: Scene;
  readonly revision: number;
};

export type DrawnMaterials = {
  /** Material id -> the last scan that saw it. */
  readonly ids: Map<string, number>;
  scans: number;
  /** The revision of the last scan. */
  revision: number;
};

export const createDrawnMaterials = (): DrawnMaterials => ({
  ids: new Map(),
  scans: 0,
  revision: -1,
});

/** Look at `view`. True = `ids` has other ids than before. */
export function scanDrawnMaterials(self: DrawnMaterials, view: DrawnScene): boolean {
  if (view.revision === self.revision) return false;
  self.revision = view.revision;
  self.scans++;
  const before = self.ids.size;
  const seen = scanLayer(self, view.scene) + scanLayer(self, view.runtime);
  const added = self.ids.size > before;
  if (seen === self.ids.size) return added;
  for (const [id, scan] of self.ids) if (scan !== self.scans) self.ids.delete(id);
  return true;
}

/** The number of ids this scan had not seen yet. */
function scanLayer(self: DrawnMaterials, { entities }: Scene): number {
  let fresh = 0;
  for (let i = 0; i < entities.length; i++) {
    const id = materialIdOfEntity(entities[i]!);
    if (id === undefined || self.ids.get(id) === self.scans) continue;
    self.ids.set(id, self.scans);
    fresh++;
  }
  return fresh;
}
