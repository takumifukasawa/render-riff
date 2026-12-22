/**
 * VI3 (plan vfx-entity-instances.md B): each stage-3 VFX lane is drawn at its entity's world
 * matrix (lane id = entity id; parents included, scene + runtime layers). The rendered scene is the
 * effective one, so script writes and timeline-driven transforms move the particles too. Applied at
 * draw time (`setLaneModelVfxLayer`): the simulation runs in the entity's local space, nothing is
 * rebuilt and no particle is lost. The free particles' lanes also have their `world.*` params, which
 * move without a scene revision: `placeFreeLanes` (free-lanes.ts) sets their matrices each frame.
 */
import { scriptWarn, worldMatrices, type Mat4 } from '@render-riff/scene';
import { laneIdsVfxLayer, setLaneModelVfxLayer } from '@render-riff/vfx';
import type { SceneSystemsSource } from '../scene/scene-systems';
import { freeLaneIds } from './free-lanes';
import { runnableVfxInstances, sceneVfxInstances } from './scene-lanes';
import type { AppVfxLayer } from './vfx-layer';

const IDENTITY: Mat4 = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

/** World matrix of each lane's entity (scene layer first, as `sceneVfxInstances`); absent = none. */
export function laneWorldMatrices(
  src: SceneSystemsSource | null,
  lanes: readonly string[],
): Map<string, Mat4> {
  const out = new Map<string, Mat4>();
  if (!src || src.source === 'none' || lanes.length === 0) return out;
  for (const layer of [src.scene, src.runtime]) {
    if (layer.entities.length === 0) continue;
    const world = worldMatrices(layer);
    for (const id of lanes) {
      const w = world.get(id);
      if (w && !out.has(id)) out.set(id, w);
    }
  }
  return out;
}

/** Scenes whose placed lanes were looked at in this window (the report is once per scene). */
const reported = new Set<string>();

/**
 * Place the layer's lanes. Call it when the scene's revision changed or lanes were added (the
 * caller holds the revision check). The first time the editor's scene of a name arrives, its lanes
 * that are not at the identity are reported once: before VI3 (the free particles: FU3) the
 * Transform did not move them. Returns the lanes' world matrices.
 */
export function syncLaneTransforms(
  layer: AppVfxLayer,
  src: SceneSystemsSource | null,
  o: { warn?: (message: string) => void; reported?: Set<string> } = {},
): ReadonlyMap<string, Mat4> {
  const lanes = laneIdsVfxLayer(layer);
  const world = laneWorldMatrices(src, lanes);
  const free = new Set(freeLaneIds(layer));
  for (const id of lanes)
    if (!free.has(id)) setLaneModelVfxLayer(layer, id, world.get(id) ?? IDENTITY);
  const seen = o.reported ?? reported;
  if (src?.source !== 'editor' || typeof src.name !== 'string' || seen.has(src.name)) return world;
  seen.add(src.name);
  // every lane the scene asks for: one whose effect file is still being read has no lane yet
  const wanted = runnableVfxInstances(sceneVfxInstances(src)).map((i) => i.id);
  const placed = laneWorldMatrices(src, wanted);
  const names = [src.scene, src.runtime]
    .flatMap((l) => l.entities)
    .filter((e) => isPlaced(placed.get(e.id)))
    .map((e) => e.name);
  if (names.length > 0) (o.warn ?? scriptWarn)(placedLanesMessage(src.name, names));
  return world;
}

/** Not the identity (1e-6: a rotation of 360 degrees is not a move). */
const isPlaced = (m: Mat4 | undefined): boolean =>
  m !== undefined && m.some((v, i) => Math.abs(v - IDENTITY[i]!) > 1e-6);

export function placedLanesMessage(scene: string, names: readonly string[]): string {
  const shown = names.slice(0, 5).join(', ') + (names.length > 5 ? `, +${names.length - 5}` : '');
  return `[vfx] scene ${scene}: the Transform now moves the particles of ${shown} (earlier versions ignored it, so the look may differ)`;
}
