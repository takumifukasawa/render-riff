/**
 * G1d (decision 0043 #6): the stage-3 VFX lanes follow the scene. Each entity with a `particles`
 * component that names an effect file (`@render-riff/scene` `vfxInstancesOf`, scene + runtime
 * layers) runs one lane, lane id = entity id, with its own particle pool and ParamSet
 * (`vfx.<entity id>`). An entity that leaves the scene (or names another effect) loses its lane;
 * a new one gets a lane as soon as its effect definition is known (built-in, or the project's
 * effect file once read). Before any scene arrives the lanes are the four the app always ran.
 */
import {
  LEGACY_VFX_LANES,
  legacyVfxLaneEntity,
  rewriteVfxParamIds,
  vfxInstancesOf,
  type VfxInstance,
} from '@render-riff/scene';
import {
  addLaneVfxLayer,
  laneIdsVfxLayer,
  removeLaneVfxLayer,
  type CustomModules,
  type EffectDef,
  type VfxLaneInstance,
} from '@render-riff/vfx';
import type { ParamSet } from '@render-riff/params';
import type { SceneSystemsSource } from '../scene/scene-systems';
import type { AppVfxLayer } from './vfx-layer';

/** The lanes before a scene arrives (source `none`): the four lanes of the old lane config. */
export const NO_SCENE_VFX_INSTANCES: readonly VfxInstance[] = LEGACY_VFX_LANES.map((l) => ({
  id: l.lane,
  effect: l.lane,
  enabled: true,
}));

/** The scene's VFX lanes (scene layer first, then runtime-only entities; ids unique). */
export function sceneVfxInstances(src: SceneSystemsSource | null | undefined): VfxInstance[] {
  if (!src || src.source === 'none') return [...NO_SCENE_VFX_INSTANCES];
  const seen = new Set<string>();
  const out: VfxInstance[] = [];
  for (const layer of [src.scene, src.runtime])
    for (const i of vfxInstancesOf(layer))
      if (!seen.has(i.id)) {
        seen.add(i.id);
        out.push(i);
      }
  return out;
}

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
      instances.push({ id: i.id, def, ...(modulesFor ? { modules: modulesFor(i.effect) } : {}) });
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
  log?: Pick<Console, 'warn'>;
};

/** Which effect each lane runs, and how to unregister its params. */
export type SceneLanes = {
  readonly deps: SceneLanesDeps;
  readonly effectOf: Map<string, string>;
  readonly unregister: Map<string, () => void>;
};

/** Track the lanes `layer` was created with (their ParamSets registered by `register`). */
export function createSceneLanes(
  layer: AppVfxLayer,
  deps: SceneLanesDeps,
  sets: (id: string) => ParamSet,
): SceneLanes {
  const self: SceneLanes = { deps, effectOf: new Map(), unregister: new Map() };
  for (const l of layer.lanes) {
    const id = l.ctl.id;
    self.effectOf.set(id, l.ctl.effect.def.id);
    self.unregister.set(id, deps.register(sets(id)));
  }
  return self;
}

/** Bring the layer's lanes to `want`. Returns the lane ids added and removed. */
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
    removed.push(id);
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

/** The lanes that run: a `particles` component switched off (`enabled: false`) runs no lane. */
export function runnableVfxInstances(want: readonly VfxInstance[]): VfxInstance[] {
  return want.filter((i) => i.enabled);
}

/**
 * The MIDI slot targets for these lanes (G1d): a `vfx.<effect>.*` target from before lanes were
 * entities follows the lane entity that runs the effect (`rewriteVfxParamIds`); one that cannot
 * follow stays as it is and comes back as a warning ("MIDI slot <n>: ...").
 */
export function midiTargetsForLanes(
  targets: readonly (string | null)[],
  lanes: readonly VfxInstance[],
): { targets: (string | null)[]; warnings: string[] } {
  const scene = { entities: lanes.map((i) => legacyVfxLaneEntity(i.id, i.effect, i.id)) };
  const warnings: string[] = [];
  const out = targets.map((t, slot) => {
    if (t === null) return t;
    const r = rewriteVfxParamIds([t], scene);
    for (const w of r.warnings) warnings.push(`MIDI slot ${slot}: ${w}`);
    return r.ids[0]!;
  });
  return { targets: out, warnings };
}
