/**
 * The stage-3 VFX layer exists only while the stage-3 view is open, but effect files (and their
 * custom module files, G2a) can change any time. This module is the seam: `Stage3View` publishes
 * its layer here; effect definitions read or edited while no layer runs are kept and handed to
 * the next layer as soon as it is published.
 */
import type { AppVfxLayer } from './vfx-layer';
import type { EditorDiagnostic } from '../../editor/diagnostics';
import {
  BUILTIN_EFFECTS,
  lanesOfEffectVfxLayer,
  rebuildLaneVfxLayer,
  rebuildStateVfxLayer,
  type CustomModules,
  type EffectDef,
} from '@render-riff/vfx';
import type { VfxLaneRebuild } from './vfx-docs';
import { effectDiffersFromBuiltin } from './lane-effects';

// G1d: lanes are scene entities (lane id = entity id); the effect file is per EFFECT and goes to
// every lane that runs it. The map below is keyed by effect id.
let layer: AppVfxLayer | null = null;
/** G0d: per effect, the definition read from the project's `vfx/<id>.vfx.json` (+ its modules). */
const effects = new Map<string, { def: EffectDef; modules: CustomModules }>();
const effectListeners = new Set<(effectId: string) => void>();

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
  if (!effectDiffersFromBuiltin(def)) return;
  void rebuildLaneVfxLayer(target, laneId, def, { modules }).then((r) => {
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

/** G0d: effect `effectId`'s file, read when the view opens (applied to its running lanes). */
export function seedLaneEffect(
  effectId: string,
  def: EffectDef,
  modules: CustomModules = new Map(),
): void {
  effects.set(effectId, { def, modules });
  if (layer) applyEffect(layer, effectId, { def, modules });
  for (const f of effectListeners) f(effectId);
}

/**
 * G1d: the definition a new lane of effect `effectId` is built from: the built-in (a project
 * copy that differs is applied by a rebuild, `laneAddedVfx`), else the project's effect file once
 * read; null = not read yet (or not readable).
 */
export function effectDefForLane(effectId: string): EffectDef | null {
  return BUILTIN_EFFECTS.get(effectId) ?? effects.get(effectId)?.def ?? null;
}

/** G2a: the compiled custom module files of `effectDefForLane(effectId)` (none for a built-in). */
export function effectModulesForLane(effectId: string): CustomModules {
  return BUILTIN_EFFECTS.has(effectId) ? new Map() : (effects.get(effectId)?.modules ?? new Map());
}

/** G1d: called with an effect id each time an effect file is read (a lane may wait for it). */
export function onLaneEffectSeeded(f: (effectId: string) => void): () => void {
  effectListeners.add(f);
  return () => effectListeners.delete(f);
}

/** G1d: lane `laneId` (effect `effectId`) was added to the running layer: hand it the file. */
export function laneAddedVfx(laneId: string, effectId: string): void {
  if (!layer) return;
  const e = effects.get(effectId);
  if (e && BUILTIN_EFFECTS.has(effectId)) applyEffectToLane(layer, laneId, e.def, e.modules);
}

/** G1c: the lanes (entity ids) of the running layer that run effect `effectId` ([]: no layer). */
export function effectLaneIds(effectId: string): string[] {
  return layer ? lanesOfEffectVfxLayer(layer, effectId) : [];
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
 * it is rebuilt (`rebuildLaneVfxLayer`) whatever the built-in holds. Resolves per lane once it runs the
 * new definition (`applied`), or after `waitMs` while it is still waiting for a frame (`staged`).
 */
export async function rebuildEffectLanes(
  effectId: string,
  def: EffectDef,
  waitMs = 5000,
  modules: CustomModules = new Map(),
): Promise<VfxLaneRebuild[]> {
  effects.set(effectId, { def, modules });
  for (const f of effectListeners) f(effectId); // a scene lane may wait for this effect
  if (!layer) return [];
  const target = layer;
  return Promise.all(
    lanesOfEffectVfxLayer(target, effectId).map(async (id): Promise<VfxLaneRebuild> => {
      const r = await rebuildLaneVfxLayer(target, id, def, { modules });
      if (r.status === 'failed')
        return { lane: id, revision: r.revision, status: 'failed', errors: r.errors };
      if (r.status === 'stale') return { lane: id, revision: r.revision, status: 'stale' };
      if (r.status === 'applied') return { lane: id, revision: r.revision, status: 'applied' };
      const live = await whenLaneLive(target, id, r.revision, waitMs);
      return { lane: id, revision: r.revision, status: live ? 'applied' : 'staged' };
    }),
  );
}

/** Publish (or retract with null) the running layer; known effect files are handed to it. */
export function setActiveVfxLayer(next: AppVfxLayer | null): void {
  layer = next;
  if (!next) return;
  for (const [id, e] of effects) applyEffect(next, id, e);
}

/**
 * G2a: the lane `update` function (`vfx-<effect>/update.glsl`, the removed separate update kernel)
 * no longer runs: its GLSL goes into a custom module file of the effect (`vfx/<name>.glsl`, listed
 * in the effect's update stack; `velocity += update(...) * deltaTime`). Until the editor lists
 * module files (G2a-2), applying the old function answers this, and nothing changes on screen.
 */
export function laneUpdateRetired(effectId: string): {
  revision: number;
  status: 'compile-failed';
  diagnostics: EditorDiagnostic[];
} {
  return {
    revision: 0,
    status: 'compile-failed',
    diagnostics: [
      {
        path: `sketches/vfx-${effectId}/update.glsl`,
        stage: 'Host',
        message:
          `vfx.${effectId}.update no longer runs (G2a): move the code into a custom module file ` +
          `vfx/<name>.glsl (velocity += update(...) * deltaTime) and add it to the update stack ` +
          `of vfx/${effectId}.vfx.json`,
        range: null,
      },
    ],
  };
}

/** Test seam: forget everything. */
export function resetActiveVfxLayer(): void {
  layer = null;
  effects.clear();
  effectListeners.clear();
}
