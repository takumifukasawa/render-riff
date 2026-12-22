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
import type { ApplyOutcomeStatus } from '../live/apply-metrics';

/** What the rebuild needs of the apply controller's outcome. */
export type FreeApplyOutcome = {
  revision: number;
  status: ApplyOutcomeStatus;
  diagnostics: readonly { message: string }[] | null;
};

export type FreeEffect = {
  /** The definition the next acceleration apply builds the lane from. */
  def: EffectDef;
};

export function createFreeEffect(def: EffectDef = FREE_PARTICLES_VFX): FreeEffect {
  return { def };
}

/** An apply outcome as the effect documents' lane rebuild. */
export function freeLaneRebuildOf(o: FreeApplyOutcome | null): VfxLaneRebuild {
  const lane = FREE_PARTICLES_LANE_ID;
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
  let o: FreeApplyOutcome | null;
  try {
    o = await deps.apply(deps.text() ?? DEFAULT_FREE_ACCELERATION);
  } catch (e) {
    self.def = prev;
    return [{ lane: FREE_PARTICLES_LANE_ID, revision: 0, status: 'failed', errors: [String(e)] }];
  }
  const r = freeLaneRebuildOf(o);
  // a newer apply superseded this one (stale): it already built from `self.def`
  if (r.status === 'failed' && self.def === def) self.def = prev;
  return [r];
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

/** The lanes that run the free-particles effect ([]: no Engine apply on this page). */
export function freeEffectLanes(): string[] {
  return active ? [FREE_PARTICLES_LANE_ID] : [];
}

/** Rebuild the free lane on `def` ([]: nothing runs it on this page). */
export function rebuildActiveFreeEffect(def: EffectDef): Promise<VfxLaneRebuild[]> {
  return active ? active(def) : Promise.resolve([]);
}
