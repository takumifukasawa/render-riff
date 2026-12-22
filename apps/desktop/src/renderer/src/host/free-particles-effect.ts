/**
 * FX-FP: the project's free-particles effect file (`vfx/freeParticles.vfx.json`, seeded like the
 * built-ins) drives the Engine's `freeParticles` lane.
 *
 * The effect documents (`stage3/vfx/vfx-docs.ts`) rebuild the lanes of an effect after every
 * edit / undo / outside change. The free particles are not a stage-3 lane: their lane is the
 * Engine's (stage 1), built by the stage-1 apply controller from the effect + the
 * `free-particles.acceleration` text (`free-particles-apply.ts`). So a document change of
 * `freeParticles` goes here: the definition becomes the one the controller builds from, and the
 * acceleration text that runs now is applied again on it (the Engine adopts the live lane's
 * particle pool, as every acceleration apply does). A build that does not go live puts the
 * previous definition back (G-R1 F5: the definition new builds start from changes only on
 * success).
 *
 * FU2: the stage-3 lanes of effect `freeParticles` follow the Engine: an apply that went live there
 * becomes what they run (`goLiveFreeEffect`: `free-particles-source.ts`, then every running lane is
 * rebuilt with the same compile result). A failed or stale apply changes nothing. While such lanes
 * run, the rebuild answers name them (entity ids) instead of `free-particles`.
 *
 * The acceleration module of the lane stays the editor function's text (the module file
 * `vfx/freeParticlesAcceleration.glsl` the document names is only read to check the document).
 */
import {
  DEFAULT_FREE_ACCELERATION,
  FREE_PARTICLES_EFFECT_ID,
  FREE_PARTICLES_VFX,
  VFX_EFFECTS_DIR,
  checkEffectDoc,
  effectFileName,
  type EffectDef,
} from '@render-riff/vfx';
import { FREE_PARTICLES_LANE_ID } from '@render-riff/features';
import { readVfxDoc, type VfxDocs, type VfxLaneRebuild } from '../stage3/vfx/vfx-docs';
import { effectLaneIds, rebuildEffectLanes } from '../stage3/vfx/active-layer';
import type { ApplyOutcomeStatus } from '../live/apply-metrics';
import { setFreeLaneRun, type FreeLaneRun } from './free-particles-source';

/** What the rebuild needs of the apply controller's outcome. */
export type FreeApplyOutcome = {
  revision: number;
  status: ApplyOutcomeStatus;
  diagnostics: readonly { message: string }[] | null;
};

export type FreeEffect = {
  /** The definition the next acceleration apply builds the lane from. */
  def: EffectDef;
  /** FU2: the stage-3 lanes' rebuild of the last apply that went live. */
  lanes: { revision: number; done: Promise<VfxLaneRebuild[]> } | null;
};

export function createFreeEffect(def: EffectDef = FREE_PARTICLES_VFX): FreeEffect {
  return { def, lanes: null };
}

/**
 * FU2: apply `revision` is live in the Engine: `run` is what `freeParticles` lanes run from now
 * on, and every running one is rebuilt with it (no compile; the particles stay when the layout
 * does). Not awaited by the apply. A lane that does not build keeps its previous version (warned).
 */
export function goLiveFreeEffect(self: FreeEffect, revision: number, run: FreeLaneRun): void {
  setFreeLaneRun(run);
  const done = rebuildEffectLanes(FREE_PARTICLES_EFFECT_ID, run.def, run.modules);
  self.lanes = { revision, done };
  void done.then((lanes) => {
    for (const l of lanes)
      if (l.status === 'failed')
        console.warn(
          `[vfx] ${FREE_PARTICLES_EFFECT_ID} (lane ${l.lane}): ${l.errors.join('; ')} (the lane keeps running)`,
        );
  });
}

/** An apply outcome as lane `lane`'s rebuild. */
export function freeLaneRebuildOf(
  o: FreeApplyOutcome | null,
  lane: string = FREE_PARTICLES_LANE_ID,
): VfxLaneRebuild {
  if (!o)
    return { lane, revision: 0, status: 'failed', errors: ['the stage-1 apply is not available'] };
  if (o.status === 'applied') return { lane, revision: o.revision, status: 'applied' };
  if (o.status === 'stale') return { lane, revision: o.revision, status: 'stale' };
  const errors = (o.diagnostics ?? []).map((d) => d.message);
  return {
    lane,
    revision: o.revision,
    status: 'failed',
    errors: errors.length > 0 ? errors : [`free particles: ${o.status}`],
  };
}

/**
 * Rebuild the Engine's lane on `def`: `apply(text)` = the stage-1 controller's apply of the
 * acceleration text that runs now (`text()`; null: none applied yet = the built-in default).
 */
export async function rebuildFreeEffect(
  self: FreeEffect,
  def: EffectDef,
  deps: {
    text: () => string | null;
    apply: (text: string) => Promise<FreeApplyOutcome | null>;
  },
): Promise<VfxLaneRebuild[]> {
  const prev = self.def;
  self.def = def;
  const answer = (x: FreeApplyOutcome | null): VfxLaneRebuild[] =>
    freeLaneNames().map((lane) => freeLaneRebuildOf(x, lane));
  let o: FreeApplyOutcome | null;
  try {
    o = await deps.apply(deps.text() ?? DEFAULT_FREE_ACCELERATION);
  } catch (e) {
    self.def = prev;
    return answer({ revision: 0, status: 'host-error', diagnostics: [{ message: String(e) }] });
  }
  const r = freeLaneRebuildOf(o);
  // a newer apply superseded this one (stale): it already built from `self.def`
  if (r.status === 'failed' && self.def === def) self.def = prev;
  if (r.status === 'applied' && self.lanes?.revision === r.revision) {
    const lanes = await self.lanes.done;
    if (lanes.length > 0) return lanes;
  }
  return answer(o);
}

/** The running `freeParticles` lanes (entity ids), else the Engine's own lane. */
function freeLaneNames(): string[] {
  const ids = effectLaneIds(FREE_PARTICLES_EFFECT_ID);
  return ids.length > 0 ? ids : [FREE_PARTICLES_LANE_ID];
}

/** Same effect; `enabled: true` is the default (a module switched off and on again keeps it). */
const sameEffect = (a: EffectDef, b: EffectDef): boolean => {
  const text = (def: EffectDef) =>
    JSON.stringify(def, (k, v: unknown) => (k === 'enabled' && v === true ? undefined : v));
  return text(a) === text(b);
};

/**
 * At start: a project that has its own `vfx/freeParticles.vfx.json` (an edited copy) runs it.
 * A project without one is not given one here (the copy is made on first use: `vfx.get`, the VFX
 * panel). Resolves the rebuild, or null when nothing differs from the shipped effect.
 */
export async function loadProjectFreeEffect(
  docs: VfxDocs,
  rebuild: (def: EffectDef) => Promise<VfxLaneRebuild[]>,
): Promise<VfxLaneRebuild[] | null> {
  const file = effectFileName(FREE_PARTICLES_EFFECT_ID);
  const files = await docs.deps.sketch.list(VFX_EFFECTS_DIR);
  if (!files.includes(file)) return null;
  await readVfxDoc(docs, FREE_PARTICLES_EFFECT_ID);
  const d = docs.files.get(FREE_PARTICLES_EFFECT_ID);
  if (!d?.history) return null;
  const r = checkEffectDoc(FREE_PARTICLES_EFFECT_ID, d.history.doc, d.modules);
  if (!r.ok || sameEffect(r.def, FREE_PARTICLES_VFX)) return null;
  return rebuild(r.def);
}

// --- the output page's one rebuilder (set by the engine service, read by vfx-docs-boot) ---------

let active: ((def: EffectDef) => Promise<VfxLaneRebuild[]>) | null = null;

/** The engine service registers how the free lane is rebuilt (null: no Engine apply). */
export function setFreeEffectRebuilder(
  f: ((def: EffectDef) => Promise<VfxLaneRebuild[]>) | null,
): void {
  active = f;
}

/**
 * The lanes that run the free-particles effect: its stage-3 lanes (entity ids) when there are any,
 * else the Engine's ([]: no Engine apply on this page).
 */
export function freeEffectLanes(): string[] {
  return active ? freeLaneNames() : [];
}

/** Rebuild the free lane on `def` ([]: nothing runs it on this page). */
export function rebuildActiveFreeEffect(def: EffectDef): Promise<VfxLaneRebuild[]> {
  return active ? active(def) : Promise.resolve([]);
}
