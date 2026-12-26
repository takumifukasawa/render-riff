/**
 * M2F: which materials of the output (material-files.ts) are still on their way: the file is not
 * read, or its shader never compiled and still may. A mesh that gets such a material keeps the look
 * it had (the packer, stage3/scene/mesh-instances.ts, asks `MeshMaterialSource.waiting`), so the
 * materials the scene has just stopped naming keep their shaders until nothing is on its way.
 * One that is missing or failed is not waited for: the rule for that applies (the built-in look).
 * Plain functions.
 */
import type { MaterialFile } from '@render-riff/scene';
import type { Materials } from './material-files';
import { pendingImages } from './material-images';

/** The shader of `f` has run once (true without one). */
export const compiledOnce = (self: Materials, f: MaterialFile): boolean =>
  f.shader === undefined || (self.params.get(f.shader)?.live ?? null) !== null;

/**
 * Whether material `id` is on its way (M4T: its images too). One the scene names since the last `sync` is, until the
 * next one had its turn (`giveUpUnasked`).
 */
export function isWaitingMaterial(self: Materials, id: string): boolean {
  if (self.overLimit.has(id)) return false;
  const e = self.entries.get(id);
  if (!e) {
    const given = self.unasked.get(id);
    if (given === undefined) self.unasked.set(id, false);
    return given !== true;
  }
  const f = e.live ?? e.file;
  if (!f) return e.state === 'idle' || e.state === 'loading';
  if (f.shader === undefined || compiledOnce(self, f))
    return pendingImages(self, e, false).length > 0;
  const s = self.slots.slots.get(f.shader);
  if (!s) return !self.slots.overLimit.has(f.shader);
  // `wait`: for the device (its code may be good), or for a file that could not be read (a failure)
  if (s.state === 'wait') return s.needsDevice;
  return s.state === 'idle' || s.state === 'loading' || s.applying > 0;
}

/**
 * At a frame boundary, after the scene was synced: a material that a mesh asked for and the scene
 * did not name is nobody's to load. Its meshes get the built-in look instead of keeping the old one.
 */
export function giveUpUnasked(self: Materials): void {
  if (self.unasked.size === 0) return;
  for (const [id, given] of self.unasked) {
    if (given) continue;
    self.unasked.set(id, true);
    self.revision++;
  }
}

/** The scene names `self.referenced` now, `before` until now. */
export function noteLeavingMaterials(self: Materials, before: ReadonlySet<string>): void {
  const { leaving, referenced } = self;
  for (const id of before) leaving.add(id);
  for (const id of referenced) leaving.delete(id);
  if (leaving.size === 0) return;
  for (const id of referenced) if (isWaitingMaterial(self, id)) return;
  leaving.clear();
}

/** At a frame boundary: a material that arrived or failed moves `revision` (the meshes change). */
export function followWaitingMaterials(self: Materials): void {
  const { waited, referenced, leaving } = self;
  for (const id of waited) {
    if (referenced.has(id) && isWaitingMaterial(self, id)) continue;
    waited.delete(id);
    self.revision++;
  }
  for (const id of referenced) if (isWaitingMaterial(self, id)) waited.add(id);
  if (waited.size > 0 || leaving.size === 0) return;
  leaving.clear();
  self.dirty = true; // their shaders are given back at the next frame
}

/** Add the shaders the leaving materials are drawn with, the latest first, up to `limit` in all. */
export function addLeavingShaders(self: Materials, shaders: Set<string>, limit: number): void {
  if (self.leaving.size === 0) return;
  for (const id of [...self.leaving].reverse()) {
    if (shaders.size >= limit) return;
    const shader = self.entries.get(id)?.live?.shader;
    if (shader !== undefined) shaders.add(shader);
  }
}
