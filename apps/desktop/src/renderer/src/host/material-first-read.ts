/**
 * M4F2: which variant a GLSL file is compiled with depends on every material in use that names it
 * (material-variant.ts), so the first compile of a file waits while the file of a material in use is
 * read for the first time. The web player has only the variants the editor drew with: one asked for
 * too early is not in its table. A material that is missing, broken or cannot be read has its answer:
 * nobody waits for it. A file that has a variant never waits (an edit compiles at once).
 * Plain functions.
 */
import type { Materials } from './material-files';

/** The file of a material in use is still on its way, and nothing is known of what it says. */
export function readsFirstMaterials(self: Materials): boolean {
  for (const id of self.referenced) {
    const e = self.entries.get(id);
    if (e?.state === 'loading' && e.file === null) return true;
  }
  return false;
}

/** Until the materials in use are read (at a frame boundary). */
export const firstMaterialsRead = (self: Materials): Promise<void> =>
  new Promise((done) => void self.held.push(done));

/** At a frame boundary: the compiles that waited go on, in their order. */
export function releaseHeldCompiles(self: Materials): void {
  if (self.held.length === 0 || readsFirstMaterials(self)) return;
  for (const go of self.held.splice(0)) go();
}
