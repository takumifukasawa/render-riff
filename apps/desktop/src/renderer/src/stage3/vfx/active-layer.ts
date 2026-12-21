/**
 * The stage-3 VFX layer exists only while the stage-3 view is open, but the editor can edit a
 * lane's `update` any time. This module is the seam: `Stage3View` publishes its layer here; the
 * editable-function registry applies through it. Edits made while no layer is running are kept
 * and handed to the next layer as soon as it is published (`VfxLayer.applyUpdate` stores the
 * source and the lane applies it when its GPU attaches).
 */
import type { ApplyOutcome } from '../../live/apply-controller';
import { isFailedApplyStatus } from '../../live/apply-metrics';
import type { AppVfxLayer } from './vfx-layer';
import {
  laneIdsVfxLayer,
  updateSourceVfxLayer,
  applyUpdateVfxLayer,
  rebuildLaneVfxLayer,
  type EffectDef,
} from '@render-riff/vfx';
import { effectDiffersFromBuiltin } from './lane-effects';

let layer: AppVfxLayer | null = null;
/** Latest text per lane (id = lane id) applied or queued from the editor. */
const sources = new Map<string, string>();
/** R401: per lane, the last text whose apply went live. */
const good = new Map<string, string>();
/** Lanes whose newest `sources` text is known to have failed. */
const failed = new Set<string>();
/** G0d: per lane, the definition read from the project's `vfx/<id>.vfx.json`. */
const effects = new Map<string, EffectDef>();

/**
 * Run lane `id` on the project's effect file when it differs from the built-in the layer was
 * built from (an untouched copy needs nothing). The lane keeps its `update` source.
 */
function applyEffect(target: AppVfxLayer, id: string, def: EffectDef): void {
  if (!laneIdsVfxLayer(target).includes(id) || !effectDiffersFromBuiltin(def)) return;
  const next = { ...def, userUpdate: { source: updateSourceVfxLayer(target, id) } };
  void rebuildLaneVfxLayer(target, id, next).then((r) => {
    if (r.status === 'failed')
      console.warn(`[vfx] vfx/${id}.vfx.json: ${r.errors.join('; ')} (the lane keeps running)`);
  });
}

/** G0d: lane `laneId`'s effect file, read when the view opens (applied to the running layer). */
export function seedLaneEffect(laneId: string, def: EffectDef): void {
  effects.set(laneId, def);
  if (layer) applyEffect(layer, laneId, def);
}

/** Record the outcome of applying `text` to lane `id` (ignored once a newer text replaced it). */
async function track(
  id: string,
  text: string,
  run: Promise<ApplyOutcome | null>,
): Promise<ApplyOutcome | null> {
  const o = await run;
  if (o && o.status === 'applied') good.set(id, text);
  if (o && sources.get(id) === text) {
    if (isFailedApplyStatus(o.status)) failed.add(id);
    else failed.delete(id);
  }
  return o;
}

/** The text a new layer starts lane `id` from: the newest, or the last good one if it failed. */
function startText(id: string, latest: string): string {
  return failed.has(id) ? (good.get(id) ?? latest) : latest;
}

/**
 * Publish (or retract with null) the running layer. Known sources are handed to it, except where
 * the layer's source is already identical. A lane whose newest source is known to have failed
 * gets its last good one instead (a new layer, e.g. after a device restore, has no previous
 * pipeline to keep drawing).
 */
export function setActiveVfxLayer(next: AppVfxLayer | null): void {
  layer = next;
  if (!next) return;
  const ids = new Set(laneIdsVfxLayer(next));
  for (const [id, def] of effects) applyEffect(next, id, def);
  for (const [id, latest] of sources) {
    const text = startText(id, latest);
    if (ids.has(id) && updateSourceVfxLayer(next, id) !== text)
      void track(id, text, applyUpdateVfxLayer(next, id, text));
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
    void track(laneId, text, applyUpdateVfxLayer(layer, laneId, text));
}

/**
 * Apply `glsl` as lane `laneId`'s `update`. Resolves null when no layer is running (the text is
 * queued for the next one).
 */
export async function applyLaneUpdate(laneId: string, glsl: string): Promise<ApplyOutcome | null> {
  sources.set(laneId, glsl);
  failed.delete(laneId);
  if (!layer || !laneIdsVfxLayer(layer).includes(laneId)) return null;
  return track(laneId, glsl, applyUpdateVfxLayer(layer, laneId, glsl));
}

/** Test seam: forget everything. */
export function resetActiveVfxLayer(): void {
  layer = null;
  sources.clear();
  good.clear();
  failed.clear();
}
