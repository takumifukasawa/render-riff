/**
 * G1d (decision 0043 #6): the stage-3 VFX lanes follow the scene. Each entity with a `particles`
 * component that names an effect file (`@render-riff/scene` `vfxInstancesOf`, scene + runtime
 * layers) runs one lane, lane id = entity id, with its own particle pool and ParamSet
 * (`vfx.<entity id>`). An entity that leaves the scene (or names another effect) loses its lane;
 * a new one gets a lane as soon as its effect definition is known (built-in, or the project's
 * effect file once read). The `free-particles` entities are lanes like the others (FU3; what they
 * have beyond that: free-lanes.ts). Before any scene arrives the lanes are those the app always ran.
 *
 * VI1c: a lane starts with its entity's overrides (`data.params` / `data.throttle`), and an
 * override edit reaches the running lane without a rebuild. The overrides are compared by value:
 * a revision that changed something else never touches the lane's live values (MIDI, the HUD).
 */
import { LEGACY_VFX_LANES, vfxInstancesOf, type VfxInstance } from '@render-riff/scene';
import { FREE_PARTICLES_LANE_ID } from '@render-riff/features';
import {
  addLaneVfxLayer,
  droppedOverridesVfxLayer,
  FREE_PARTICLES_EFFECT_ID,
  laneIdsVfxLayer,
  laneParamsId,
  paramsVfxLayer,
  removeLaneVfxLayer,
  setLaneHostParamsVfxLayer,
  setLaneOverridesVfxLayer,
  THROTTLE_PARAM,
  type CustomModules,
  type DroppedLaneOverride,
  type EffectDef,
  type FreeHostGlobals,
  type LaneOverrides,
  type VfxLaneInstance,
} from '@render-riff/vfx';
import { resetParams, setParamAny, type ParamSet } from '@render-riff/params';
import type { SceneSystemsSource } from '../scene/scene-systems';
import type { AppVfxLayer } from './vfx-layer';

/**
 * The lanes before a scene arrives (source `none`): the four lanes of the old lane config and the
 * free particles.
 */
export const NO_SCENE_VFX_INSTANCES: readonly VfxInstance[] = [
  ...LEGACY_VFX_LANES.map((l) => ({ id: l.lane, effect: l.lane, enabled: true })),
  { id: FREE_PARTICLES_LANE_ID, effect: FREE_PARTICLES_EFFECT_ID, enabled: true },
];

/** The scene's VFX lanes (scene layer first, then runtime-only entities; ids unique). */
export function sceneVfxInstances(src: SceneSystemsSource | null | undefined): VfxInstance[] {
  if (!src || src.source === 'none') return [...NO_SCENE_VFX_INSTANCES];
  const seen = new Set<string>();
  const out: VfxInstance[] = [];
  for (const layer of [src.scene, src.runtime])
    for (const i of vfxInstancesOf(layer, { freeParticles: true }))
      if (!seen.has(i.id)) {
        seen.add(i.id);
        out.push(i);
      }
  return out;
}

/** The overrides of a scene instance, in the layer's shape. */
const overridesOf = (i: VfxInstance): LaneOverrides => ({
  ...(i.params !== undefined ? { params: i.params } : {}),
  ...(i.throttle !== undefined ? { throttle: i.throttle } : {}),
});

/** Same overrides by value (another key order counts as a change: the layer finds none in it). */
const sameOverrides = (a: LaneOverrides, b: LaneOverrides): boolean =>
  a.throttle === b.throttle &&
  (a.params === b.params || JSON.stringify(a.params) === JSON.stringify(b.params));

/** The layer's lane instances for `want` whose effect is known (the rest wait, `missing`). */
export function laneInstancesFor(
  want: readonly VfxInstance[],
  defFor: (effect: string) => EffectDef | null,
  modulesFor?: (effect: string) => CustomModules,
): { instances: VfxLaneInstance[]; missing: string[] } {
  const instances: VfxLaneInstance[] = [];
  const missing: string[] = [];
  for (const i of want) {
    const def = defFor(i.effect);
    if (def)
      instances.push({
        id: i.id,
        def,
        ...(modulesFor ? { modules: modulesFor(i.effect) } : {}),
        ...overridesOf(i),
      });
    else if (!missing.includes(i.effect)) missing.push(i.effect);
  }
  return { instances, missing };
}

export type SceneLanesDeps = {
  defFor: (effect: string) => EffectDef | null;
  /** G2a: the compiled custom module files of `defFor(effect)`; default none. */
  modulesFor?: (effect: string) => CustomModules;
  /** A lane was added: register its ParamSet; returns its unregister. */
  register: (set: ParamSet) => () => void;
  /** A lane was added (after its params are registered). */
  added?: (laneId: string, effectId: string) => void;
  /** An effect a lane needs is not known yet (read its file; call `sync` again after). */
  missing?: (effectId: string) => void;
  /**
   * Whether lane `laneId` runs the definition it is meant to (default: always). While its effect
   * file is being read or built, an override of a module only the file has does not fit yet: it
   * is not warned about.
   */
  settled?: (laneId: string, effectId: string) => boolean;
  log?: Pick<Console, 'warn'>;
};

/** Which effect each lane runs, and how to unregister its params. */
export type SceneLanes = {
  readonly deps: SceneLanesDeps;
  readonly effectOf: Map<string, string>;
  readonly unregister: Map<string, () => void>;
  /** Per lane: the dropped overrides last looked at, and the warnings that hold for them. */
  readonly dropped: Map<string, { list: readonly DroppedLaneOverride[]; warned: Set<string> }>;
};

/** Track the lanes `layer` was created with (their ParamSets registered by `register`). */
export function createSceneLanes(
  layer: AppVfxLayer,
  deps: SceneLanesDeps,
  sets: (id: string) => ParamSet,
): SceneLanes {
  const self: SceneLanes = { deps, effectOf: new Map(), unregister: new Map(), dropped: new Map() };
  for (const l of layer.lanes) {
    const id = l.ctl.id;
    self.effectOf.set(id, l.ctl.effect.def.id);
    self.unregister.set(id, deps.register(sets(id)));
  }
  return self;
}

/**
 * Bring the layer's lanes to `want`: lanes added / removed, and the overrides of a lane that stays
 * replaced when they changed. Returns the lane ids added and removed.
 */
export function syncSceneLanes(
  self: SceneLanes,
  layer: AppVfxLayer,
  want: readonly VfxInstance[],
): { added: string[]; removed: string[] } {
  const added: string[] = [];
  const removed: string[] = [];
  const wanted = new Map(want.map((i) => [i.id, i.effect]));
  for (const id of laneIdsVfxLayer(layer)) {
    if (wanted.get(id) === self.effectOf.get(id)) continue;
    removeLaneVfxLayer(layer, id);
    self.unregister.get(id)?.();
    self.unregister.delete(id);
    self.effectOf.delete(id);
    self.dropped.delete(id);
    removed.push(id);
  }
  const instanceOf = new Map(want.map((i) => [i.id, i]));
  for (const l of layer.lanes) {
    const next = overridesOf(instanceOf.get(l.ctl.id)!);
    if (!sameOverrides(l.overrides, next)) setLaneOverridesVfxLayer(layer, l.ctl.id, next);
  }
  const { instances, missing } = laneInstancesFor(
    want.filter((i) => !self.effectOf.has(i.id)),
    self.deps.defFor,
    self.deps.modulesFor,
  );
  for (const inst of instances) {
    let set: ParamSet;
    try {
      set = addLaneVfxLayer(layer, inst);
    } catch (e) {
      (self.deps.log ?? console).warn(`[vfx] lane ${inst.id} (${inst.def.id}): ${String(e)}`);
      continue;
    }
    self.effectOf.set(inst.id, inst.def.id);
    self.unregister.set(inst.id, self.deps.register(set));
    self.deps.added?.(inst.id, inst.def.id);
    added.push(inst.id);
  }
  for (const effect of missing) self.deps.missing?.(effect);
  return { added, removed };
}

/**
 * Warn about the overrides the lanes ignore (no such module / param, out of range, ...): once per
 * lane, override and reason, again only after it fitted in between. Call it once per frame: a
 * lane's list changes when its overrides change and when a rebuilt effect swaps in.
 */
export function warnDroppedOverrides(self: SceneLanes, layer: AppVfxLayer): void {
  for (const l of layer.lanes) {
    const id = l.ctl.id;
    const list = droppedOverridesVfxLayer(layer, id);
    const last = self.dropped.get(id);
    if (last?.list === list) continue;
    const effect = l.ctl.effect.def.id;
    if (self.deps.settled && !self.deps.settled(id, effect)) continue;
    const warned = new Set<string>();
    for (const d of list) {
      const key = `${d.id}\n${d.reason}`;
      warned.add(key);
      if (last?.warned.has(key)) continue;
      (self.deps.log ?? console).warn(
        `[vfx] entity ${id} (effect ${effect}): the override ${d.id} = ${JSON.stringify(d.value)} is ignored: ${d.reason}`,
      );
    }
    self.dropped.set(id, { list, warned });
  }
}

/**
 * FU2: write the frame's host values (`resolution`, `audio[8]`, `midi[16]`) to every lane with
 * `host*` params: the lanes of `freeParticles` and of its copies. Call it once per frame before the
 * lanes step. `values` may be one object reused by the caller (the lanes copy it).
 */
export function writeLaneHosts(layer: AppVfxLayer, values: FreeHostGlobals): void {
  for (const l of layer.lanes) setLaneHostParamsVfxLayer(layer, l.ctl.id, values);
}

/**
 * Restart: every lane's params back to their defaults as they are now (the effect file's values
 * with the entity's overrides; both may have changed since the lane was made). `start`: the
 * Throttle a lane was started with instead of its default (dev flags).
 */
export function restartLaneParams(layer: AppVfxLayer, start: ReadonlyMap<ParamSet, number>): void {
  for (const id of laneIdsVfxLayer(layer)) {
    const set = paramsVfxLayer(layer, id);
    resetParams(set);
    const throttle = start.get(set);
    if (throttle !== undefined) setParamAny(set, THROTTLE_PARAM, throttle);
  }
}

/**
 * The stage-3 view opens again: which Throttles known from before it closed (`before` = the lanes
 * then) are out of date, because the entity's saved Throttle or effect changed meanwhile or it ran
 * no lane then. Returns their global param ids; those lanes start from the authored value.
 */
export function staleThrottleIds(
  before: readonly VfxInstance[],
  now: readonly VfxInstance[],
): string[] {
  const old = new Map(runnableVfxInstances(before).map((i) => [i.id, i]));
  return now
    .filter((i) => {
      const o = old.get(i.id);
      return !o || o.effect !== i.effect || o.throttle !== i.throttle;
    })
    .map((i) => `${laneParamsId(i.id)}.${THROTTLE_PARAM}`);
}

/** The lanes that run: a `particles` component switched off (`enabled: false`) runs no lane. */
export function runnableVfxInstances(want: readonly VfxInstance[]): VfxInstance[] {
  return want.filter((i) => i.enabled);
}

/** G1d: the MIDI slot targets for these lanes (moved to `midi/lane-targets.ts`, G-R2: the editor shows them too). */
export { midiTargetsForLanes } from '../../midi/lane-targets';
