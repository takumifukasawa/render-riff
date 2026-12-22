/**
 * FU3 (docs/plans/completed/free-particles-unify.md): what the stage-3 lanes of effect `freeParticles`
 * have beyond an ordinary lane.
 *
 * - `vfx.free-particles.*`, the ids from before those lanes were entities, are second ids of ONE
 *   lane's params (`freeLaneAliases`): the first free-particles entity's (`freeLaneOwner`). One
 *   value, no copy: MIDI, timeline tracks, `params.set` and scripts resolve to the entity's param,
 *   which is the one listed and saved.
 * - `vfx.free-particles.world.*` (`FreeWorld`) places all of them: a lane's matrix is its entity's
 *   world matrix x the world params (`placeFreeLanes`, every frame: the anchor and the params move
 *   without a scene revision).
 * Pure apart from the layer calls.
 */
import {
  FREE_PARTICLES_EFFECT_ID,
  freeLookParamId,
  freeWorldOffset,
  latchFreeWorld,
  laneParamsId,
  paramsVfxLayer,
  setLaneModelVfxLayer,
  THROTTLE_PARAM,
  tickFreeWorld,
  writeFreeLaneMatrix,
  type EffectDef,
  type FreeWorld,
  type FreeWorldPoses,
} from '@render-riff/vfx';
import { FREE_PARTICLES_LANE_ID } from '@render-riff/features';
import { getParam, type ParamValue } from '@render-riff/params';
import type { Mat4, VfxInstance } from '@render-riff/scene';
import type { AppVfxLayer } from './vfx-layer';

/**
 * The entity `vfx.free-particles.*` belongs to: the first that runs the free particles (scene
 * order, switched off counts). An entity whose id is literally `free-particles` has these ids as its
 * own: it goes first when it runs the free particles, and there is no owner when it does not.
 */
export function freeLaneOwner(instances: readonly VfxInstance[]): string | null {
  const free = (i: VfxInstance) => i.effect === FREE_PARTICLES_EFFECT_ID;
  const literal = instances.find((i) => i.id === FREE_PARTICLES_LANE_ID);
  if (literal) return free(literal) ? literal.id : null;
  return instances.find(free)?.id ?? null;
}

const ALIAS_IDS = [THROTTLE_PARAM, 'pointSize', 'opacity'].map(
  (p) => `vfx.${FREE_PARTICLES_LANE_ID}.${p}`,
);

/** Second id -> the owner's param (`def`: the effect it runs, for its render module's id). */
export function freeLaneAliases(owner: string | null, def: EffectDef): Map<string, string> {
  const out = new Map<string, string>();
  if (owner === null) return out;
  for (const id of ALIAS_IDS) {
    const to = id.endsWith(`.${THROTTLE_PARAM}`)
      ? `${laneParamsId(owner)}.${THROTTLE_PARAM}`
      : freeLookParamId(id, owner, def);
    if (to !== null && to !== id) out.set(id, to);
  }
  return out;
}

/**
 * Param values from an older session or file, with the second ids moved to the ids they lead to. A
 * value under the entity's own id wins, and a second id that leads nowhere is dropped, so none of
 * them can later overwrite the entity's value.
 */
export function foldFreeParams<T>(
  values: Readonly<Record<string, T>>,
  owner: string | null,
  def: EffectDef,
): Record<string, T> {
  const to = freeLaneAliases(owner, def);
  const own = owner === FREE_PARTICLES_LANE_ID ? ALIAS_IDS[0] : null;
  const out: Record<string, T> = {};
  for (const [id, v] of Object.entries(values))
    if (!ALIAS_IDS.includes(id) || id === own) out[id] = v;
  for (const [id, target] of to) if (id in values && !(target in out)) out[target] = values[id]!;
  return out;
}

const isFree = (l: AppVfxLayer['lanes'][number]): boolean =>
  l.ctl.effect.def.id === FREE_PARTICLES_EFFECT_ID;

/** The running lanes of the free particles, in lane order. */
export const freeLaneIds = (layer: AppVfxLayer): string[] =>
  layer.lanes.filter(isFree).map((l) => l.ctl.id);

const IDENTITY: Mat4 = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const scratch = new Float32Array(16);

/**
 * Once per frame: place every free-particles lane (`entities`: their world matrices, absent =
 * identity). The anchor is latched while some lane has a Throttle, not before.
 */
export function placeFreeLanes(
  layer: AppVfxLayer,
  world: FreeWorld,
  entities: ReadonlyMap<string, ArrayLike<number>>,
  poses: () => FreeWorldPoses,
  dt: number,
): void {
  let throttle = 0;
  let any = false;
  for (const l of layer.lanes) {
    if (!isFree(l)) continue;
    any = true;
    throttle = Math.max(
      throttle,
      getParam(paramsVfxLayer(layer, l.ctl.id), THROTTLE_PARAM) as ParamValue as number,
    );
  }
  if (!any) return;
  tickFreeWorld(world, throttle, dt);
  if (throttle > 0 && !world.anchor) latchFreeWorld(world, poses());
  const offset = freeWorldOffset(world);
  const scale = getParam(world.params, 'scale');
  for (const l of layer.lanes) {
    if (!isFree(l)) continue;
    writeFreeLaneMatrix(scratch, entities.get(l.ctl.id) ?? IDENTITY, offset, scale);
    setLaneModelVfxLayer(layer, l.ctl.id, scratch);
  }
}
