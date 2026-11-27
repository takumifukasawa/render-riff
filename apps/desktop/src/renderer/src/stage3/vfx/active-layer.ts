/**
 * The stage-3 VFX layer exists only while the stage-3 view is open, but the editor can edit a
 * lane's `update` any time. This module is the seam: `Stage3View` publishes its layer here; the
 * editable-function registry applies through it. Edits made while no layer is running are kept
 * and handed to the next layer as soon as it is published (`VfxLayer.applyUpdate` stores the
 * source and the lane applies it when its GPU attaches).
 */
import type { ApplyOutcome } from '../../live/apply-controller';
import type { AppVfxLayer } from './vfx-layer';
import { laneIdsVfxLayer, updateSourceVfxLayer, applyUpdateVfxLayer } from '@render-riff/vfx';

let layer: AppVfxLayer | null = null;
/** Latest text per lane (id = lane id) applied or queued from the editor. */
const sources = new Map<string, string>();

export function activeVfxLayer(): AppVfxLayer | null {
  return layer;
}

/** Is a layer running (the stage-3 view is open)? */
export function vfxLayerRunning(): boolean {
  return layer !== null;
}

/**
 * Publish (or retract with null) the running layer. Known sources are handed to it, except where
 * the layer's source is already identical.
 */
export function setActiveVfxLayer(next: AppVfxLayer | null): void {
  layer = next;
  if (!next) return;
  const ids = new Set(laneIdsVfxLayer(next));
  for (const [id, text] of sources) {
    if (ids.has(id) && updateSourceVfxLayer(next, id) !== text)
      void applyUpdateVfxLayer(next, id, text);
  }
}

/**
 * A lane's saved source (read from its file when the view opens). Applied unless an edit was
 * already applied or queued from the editor this session (that one is newer).
 */
export function seedLaneSource(laneId: string, text: string): void {
  if (sources.has(laneId)) return;
  sources.set(laneId, text);
  if (
    layer &&
    laneIdsVfxLayer(layer).includes(laneId) &&
    updateSourceVfxLayer(layer, laneId) !== text
  )
    void applyUpdateVfxLayer(layer, laneId, text);
}

/**
 * Apply `glsl` as lane `laneId`'s `update`. Resolves null when no layer is running (the text is
 * queued for the next one).
 */
export async function applyLaneUpdate(laneId: string, glsl: string): Promise<ApplyOutcome | null> {
  sources.set(laneId, glsl);
  if (!layer || !laneIdsVfxLayer(layer).includes(laneId)) return null;
  return applyUpdateVfxLayer(layer, laneId, glsl);
}

/** Test seam: forget everything. */
export function resetActiveVfxLayer(): void {
  layer = null;
  sources.clear();
}
