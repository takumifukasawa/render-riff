/**
 * The stage-3 VFX layer exists only while the stage-3 view is open, but effect files (and their
 * custom module files, G2a) can change any time. This module is the seam: `Stage3View` publishes
 * its layer here; effect definitions read or edited while no layer runs are kept and handed to
 * the next layer as soon as it is published.
 */
import type { AppVfxLayer } from './vfx-layer';
import {
  BUILTIN_EFFECTS,
  FREE_PARTICLES_EFFECT_ID,
  lanesOfEffectVfxLayer,
  rebuildLaneVfxLayer,
  rebuildStateVfxLayer,
  type CustomModules,
  type EffectDef,
  type VfxRebuildResult,
} from '@render-riff/vfx';
import { freeLaneRun } from '../../host/free-particles-source';
import type { VfxLaneRebuild } from './vfx-docs';
import { effectDiffersFromBuiltin } from './lane-effects';

// G1d: lanes are scene entities (lane id = entity id); the effect file is per EFFECT and goes to
// every lane that runs it. The map below is keyed by effect id.
let layer: AppVfxLayer | null = null;
/** G0d: per effect, the definition read from the project's `vfx/<id>.vfx.json` (+ its modules). */
const effects = new Map<string, { def: EffectDef; modules: CustomModules }>();
/** RA1: per effect, the number of the edit `effects` holds (`rebuildEffectLanes` counts them). */
const heldEdits = new Map<string, number>();
let editCount = 0;
const effectListeners = new Set<(effectId: string) => void>();
/** VI1c: per lane, its latest rebuild (`revision`: staged, live once the lane runs it). */
const builds = new Map<string, { done: boolean; revision: number | null }>();

/** `rebuildLaneVfxLayer`, remembered until the lane runs the result (`laneSettled`). */
async function buildLane(
  target: AppVfxLayer,
  laneId: string,
  def: EffectDef,
  modules: CustomModules,
): Promise<VfxRebuildResult> {
  const b: { done: boolean; revision: number | null } = { done: false, revision: null };
  builds.set(laneId, b);
  try {
    const r = await rebuildLaneVfxLayer(target, laneId, def, { modules });
    if (r.status === 'staged') b.revision = r.revision;
    return r;
  } finally {
    b.done = true;
  }
}

/** VI1c: no rebuild of lane `laneId` is being built or waiting for its frame. */
export function laneSettled(laneId: string): boolean {
  const b = builds.get(laneId);
  if (!layer || !b) return true;
  if (!b.done) return false;
  if (b.revision !== null && (rebuildStateVfxLayer(layer, laneId).revision ?? -1) < b.revision)
    return false;
  builds.delete(laneId);
  return true;
}

/**
 * Run lane `laneId` on the project's effect file when it differs from the built-in the lane was
 * built from (an untouched copy needs nothing).
 */
function applyEffectToLane(
  target: AppVfxLayer,
  laneId: string,
  def: EffectDef,
  modules: CustomModules,
): void {
  if (effectDiffersFromBuiltin(def)) handToLane(target, laneId, def, modules);
}

/** Rebuild lane `laneId` on `def` without an answer; a failure is a warning. */
function handToLane(
  target: AppVfxLayer,
  laneId: string,
  def: EffectDef,
  modules: CustomModules,
): void {
  void buildLane(target, laneId, def, modules).then((r) => {
    if (r.status === 'failed')
      console.warn(
        `[vfx] vfx/${def.id}.vfx.json (lane ${laneId}): ${r.errors.join('; ')} (the lane keeps running)`,
      );
  });
}

function applyEffect(
  target: AppVfxLayer,
  effectId: string,
  e: { def: EffectDef; modules: CustomModules },
): void {
  for (const id of lanesOfEffectVfxLayer(target, effectId))
    applyEffectToLane(target, id, e.def, e.modules);
}

/**
 * G0d: effect `effectId`'s file, read when the view opens (applied to its running lanes). FU2:
 * nothing for `freeParticles`, whose lanes run the applied acceleration (`freeLaneRun`).
 */
export function seedLaneEffect(
  effectId: string,
  def: EffectDef,
  modules: CustomModules = new Map(),
): void {
  if (effectId === FREE_PARTICLES_EFFECT_ID) return;
  effects.set(effectId, { def, modules });
  if (layer) applyEffect(layer, effectId, { def, modules });
  for (const f of effectListeners) f(effectId);
}

/**
 * G1d: the definition a new lane of effect `effectId` is built from: the built-in (a project
 * copy that differs is applied by a rebuild, `laneAddedVfx`), else the project's effect file once
 * read; null = not read yet (or not readable). FU2: `freeParticles` = what the last apply made live
 * (`freeLaneRun`), always known.
 */
export function effectDefForLane(effectId: string): EffectDef | null {
  if (effectId === FREE_PARTICLES_EFFECT_ID) return freeLaneRun().def;
  return BUILTIN_EFFECTS.get(effectId) ?? effects.get(effectId)?.def ?? null;
}

/** G2a: the compiled custom module files of `effectDefForLane(effectId)` (none for a built-in). */
export function effectModulesForLane(effectId: string): CustomModules {
  if (effectId === FREE_PARTICLES_EFFECT_ID) return freeLaneRun().modules;
  return BUILTIN_EFFECTS.has(effectId) ? new Map() : (effects.get(effectId)?.modules ?? new Map());
}

/** RD1: the compiled modules of every effect file the lanes run (or start from). */
export const laneEffectModules = (): CustomModules[] => [...effects.values()].map((e) => e.modules);

/** G1d: called with an effect id each time an effect file is read (a lane may wait for it). */
export function onLaneEffectSeeded(f: (effectId: string) => void): () => void {
  effectListeners.add(f);
  return () => effectListeners.delete(f);
}

/** G1d: lane `laneId` (effect `effectId`) was added to the running layer: hand it the file. */
export function laneAddedVfx(laneId: string, effectId: string): void {
  builds.delete(laneId); // a build of the lane that had this id before
  if (!layer) return;
  const e = effects.get(effectId);
  if (e && BUILTIN_EFFECTS.has(effectId)) applyEffectToLane(layer, laneId, e.def, e.modules);
}

/** G1c: the lanes (entity ids) of the running layer that run effect `effectId` ([]: no layer). */
export function effectLaneIds(effectId: string): string[] {
  return layer ? lanesOfEffectVfxLayer(layer, effectId) : [];
}

/**
 * VI1c: lane `laneId` runs with its entity's own value for param `param` (`<module id>.<param>`)
 * instead of the effect file's. An override that does not fit the effect does not count.
 */
export function laneOverridesParam(laneId: string, param: string): boolean {
  return layer?.lanes.find((l) => l.ctl.id === laneId)?.filtered.applied.has(param) ?? false;
}

/** Resolves true once lane `id` runs `revision` (false: timed out, or the lane went away). */
function whenLaneLive(
  target: AppVfxLayer,
  id: string,
  revision: number,
  ms: number,
): Promise<boolean> {
  const until = Date.now() + ms;
  return new Promise((resolve) => {
    const poll = () => {
      let live: number | null;
      try {
        live = rebuildStateVfxLayer(target, id).revision;
      } catch {
        return resolve(false); // the lane left the layer
      }
      if (live !== null && live >= revision) return resolve(true);
      if (Date.now() > until) return resolve(false);
      setTimeout(poll, 16);
    };
    poll();
  });
}

/**
 * G1c: effect `effectId` changed (its file, or a `vfx.*` edit): `def` is from now on the
 * definition its lanes run (with its compiled custom module files, G2a); every running lane of
 * it is rebuilt (`rebuildLaneVfxLayer`) whatever the built-in holds. Resolves per lane once the
 * build is known: `applied`, `failed`, `stale`, or `staged` (built, waiting for a frame:
 * `whenEffectLanesLive` waits for it; G-R1 F6: never here, so an edit queue does not stall).
 * G-R1 F5: `def` becomes the definition new lanes start from only when no lane failed to build it
 * (FU2: not for `freeParticles`: its definition is the Engine's, `goLiveFreeEffect`).
 * RA1: a build that Stage 3's closing or a lost device interrupted is `stale`; when the view is
 * open again by then, its lanes get `def` too. An edit that ends after a newer one changes nothing.
 */
export async function rebuildEffectLanes(
  effectId: string,
  def: EffectDef,
  modules: CustomModules = new Map(),
): Promise<VfxLaneRebuild[]> {
  const target = layer;
  const edit = ++editCount;
  const out = target
    ? await Promise.all(
        lanesOfEffectVfxLayer(target, effectId).map(async (id): Promise<VfxLaneRebuild> => {
          const r = await buildLane(target, id, def, modules);
          if (r.status === 'failed')
            return { lane: id, revision: r.revision, status: 'failed', errors: r.errors };
          if (r.status === 'stale') return { lane: id, revision: r.revision, status: 'stale' };
          return { lane: id, revision: r.revision, status: r.status };
        }),
      )
    : [];
  if (out.every((r) => r.status !== 'failed')) {
    if (effectId !== FREE_PARTICLES_EFFECT_ID && edit > (heldEdits.get(effectId) ?? 0)) {
      heldEdits.set(effectId, edit);
      effects.set(effectId, { def, modules });
      if (layer && layer !== target)
        for (const id of lanesOfEffectVfxLayer(layer, effectId))
          handToLane(layer, id, def, modules);
    }
    for (const f of effectListeners) f(effectId); // a scene lane may wait for this effect
  }
  return out;
}

/**
 * G-R1 F6: the `staged` lanes of a rebuild once they run it (`applied`), or after `waitMs` while
 * still waiting for a frame (`staged`). Other lanes are answered as they are.
 */
export function whenEffectLanesLive(
  lanes: readonly VfxLaneRebuild[],
  waitMs = 5000,
): Promise<VfxLaneRebuild[]> {
  const target = layer;
  return Promise.all(
    lanes.map(async (r): Promise<VfxLaneRebuild> => {
      if (r.status !== 'staged' || !target) return r;
      const live = await whenLaneLive(target, r.lane, r.revision, waitMs);
      return { lane: r.lane, revision: r.revision, status: live ? 'applied' : 'staged' };
    }),
  );
}

/** VX3b: the running layer (null: the stage-3 view is closed). */
export function activeVfxLayer(): AppVfxLayer | null {
  return layer;
}

/** Publish (or retract with null) the running layer; known effect files are handed to it. */
export function setActiveVfxLayer(next: AppVfxLayer | null): void {
  layer = next;
  builds.clear();
  if (!next) return;
  for (const [id, e] of effects) applyEffect(next, id, e);
}

/** Test seam: forget everything. */
export function resetActiveVfxLayer(): void {
  layer = null;
  builds.clear();
  effects.clear();
  heldEdits.clear();
  effectListeners.clear();
}
