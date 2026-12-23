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
 * VX1c: the document's other module files and its `{expr}` params are built with it.
 */
import {
  DEFAULT_FREE_ACCELERATION,
  FREE_PARTICLES_EFFECT_ID,
  FREE_PARTICLES_VFX,
  VFX_EFFECTS_DIR,
  checkEffectDoc,
  customModuleBlock,
  effectFileName,
  locateKernelMessage,
  type CustomModules,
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
  diagnostics:
    | readonly {
        message: string;
        /** The kernel and the place in it (a WebGPU message). */
        wgsl?: { text: string; position?: { line: number; column: number } };
      }[]
    | null;
};

export type FreeEffect = {
  /** The definition the next acceleration apply builds the lane from. */
  def: EffectDef;
  /** VX1c: the compiled module files and expressions of `def` (the acceleration's is the text's). */
  modules: CustomModules;
  /** FU2: the stage-3 lanes' rebuild of the last apply that went live. */
  lanes: { revision: number; done: Promise<VfxLaneRebuild[]> } | null;
  /** VX1c: the newest rebuild not settled yet (null: none), and the function applies under way. */
  rebuild: Promise<unknown> | null;
  readonly applies: Set<Promise<unknown>>;
  /** VX1c: a rebuild's apply runs (its outcome is the effect edit's, not the function editor's). */
  rebuilding: boolean;
};

export function createFreeEffect(
  def: EffectDef = FREE_PARTICLES_VFX,
  modules: CustomModules = new Map(),
): FreeEffect {
  return { def, modules, lanes: null, rebuild: null, applies: new Set(), rebuilding: false };
}

/**
 * VX1c: an apply of the acceleration function. It waits for the effect rebuilds asked for before
 * it, and a rebuild waits for the applies before it: in the apply controller the newer of two drops
 * the older, and here each carries a change of its own. Applies among themselves stay latest-wins.
 */
export function applyFreeFunction<T>(self: FreeEffect, apply: () => Promise<T>): Promise<T> {
  const run = self.rebuild ? self.rebuild.then(apply) : apply();
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  self.applies.add(settled);
  void settled.then(() => self.applies.delete(settled));
  return run;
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

/** A diagnostic as an effect edit reports it: `<module file>:<line>:` when it is in one (VX1c). */
function effectErrorOf(
  d: NonNullable<FreeApplyOutcome['diagnostics']>[number],
  modules: CustomModules,
): string {
  const pos = d.wgsl?.position;
  if (!d.wgsl || !pos) return d.message;
  const blocks = [...modules].flatMap(([id, m]) => {
    const b = customModuleBlock(id, 'update', m);
    return b.ok ? [b.block] : [];
  });
  const at = locateKernelMessage(d.wgsl.text, blocks, pos.line, pos.column);
  return at ? `${at.path}:${at.line}: ${d.message}` : d.message;
}

/** An apply outcome as lane `lane`'s rebuild (`modules`: the ones it was built with). */
export function freeLaneRebuildOf(
  o: FreeApplyOutcome | null,
  lane: string = FREE_PARTICLES_LANE_ID,
  modules: CustomModules = new Map(),
): VfxLaneRebuild {
  if (!o)
    return { lane, revision: 0, status: 'failed', errors: ['the stage-1 apply is not available'] };
  if (o.status === 'applied') return { lane, revision: o.revision, status: 'applied' };
  if (o.status === 'stale') return { lane, revision: o.revision, status: 'stale' };
  const errors = (o.diagnostics ?? []).map((d) => effectErrorOf(d, modules));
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
 * `modules` = the document's compiled module files and expressions (VX1c). Rebuilds run one at a
 * time, after the function applies asked for earlier (`applyFreeFunction`).
 */
export function rebuildFreeEffect(
  self: FreeEffect,
  def: EffectDef,
  modules: CustomModules,
  deps: FreeRebuildDeps,
): Promise<VfxLaneRebuild[]> {
  const before = [...(self.rebuild ? [self.rebuild] : []), ...self.applies];
  const run =
    before.length > 0
      ? Promise.all(before).then(() => rebuildNow(self, def, modules, deps))
      : rebuildNow(self, def, modules, deps);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  self.rebuild = settled;
  void settled.then(() => {
    if (self.rebuild === settled) self.rebuild = null;
  });
  return run;
}

export type FreeRebuildDeps = {
  text: () => string | null;
  apply: (text: string) => Promise<FreeApplyOutcome | null>;
};

async function rebuildNow(
  self: FreeEffect,
  def: EffectDef,
  modules: CustomModules,
  deps: FreeRebuildDeps,
): Promise<VfxLaneRebuild[]> {
  const prev = { def: self.def, modules: self.modules };
  Object.assign(self, { def, modules, rebuilding: true });
  const answer = (x: FreeApplyOutcome | null): VfxLaneRebuild[] =>
    freeLaneNames().map((lane) => freeLaneRebuildOf(x, lane, modules));
  let o: FreeApplyOutcome | null;
  try {
    o = await deps.apply(deps.text() ?? DEFAULT_FREE_ACCELERATION);
  } catch (e) {
    Object.assign(self, prev);
    return answer({ revision: 0, status: 'host-error', diagnostics: [{ message: String(e) }] });
  } finally {
    self.rebuilding = false;
  }
  const r = freeLaneRebuildOf(o);
  // a newer apply superseded this one (stale): it already built from `self.def`
  if (r.status === 'failed' && self.def === def) Object.assign(self, prev);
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
  rebuild: FreeEffectRebuilder,
): Promise<VfxLaneRebuild[] | null> {
  const file = effectFileName(FREE_PARTICLES_EFFECT_ID);
  const files = await docs.deps.sketch.list(VFX_EFFECTS_DIR);
  if (!files.includes(file)) return null;
  await readVfxDoc(docs, FREE_PARTICLES_EFFECT_ID);
  const d = docs.files.get(FREE_PARTICLES_EFFECT_ID);
  if (!d?.history) return null;
  const r = checkEffectDoc(FREE_PARTICLES_EFFECT_ID, d.history.doc, d.modules);
  if (!r.ok || sameEffect(r.def, FREE_PARTICLES_VFX)) return null;
  return rebuild(r.def, d.modules);
}

// --- the output page's one rebuilder (set by the engine service, read by vfx-docs-boot) ---------

export type FreeEffectRebuilder = (
  def: EffectDef,
  modules: CustomModules,
) => Promise<VfxLaneRebuild[]>;

let active: FreeEffectRebuilder | null = null;

/** The engine service registers how the free lane is rebuilt (null: no Engine apply). */
export function setFreeEffectRebuilder(f: FreeEffectRebuilder | null): void {
  active = f;
}

/**
 * The lanes that run the free-particles effect: its stage-3 lanes (entity ids) when there are any,
 * else the Engine's ([]: no Engine apply on this page).
 */
export function freeEffectLanes(): string[] {
  return active ? freeLaneNames() : [];
}

/** Rebuild the free lane on `def` and its compiled modules ([]: nothing runs it on this page). */
export function rebuildActiveFreeEffect(
  def: EffectDef,
  modules: CustomModules = new Map(),
): Promise<VfxLaneRebuild[]> {
  return active ? active(def, modules) : Promise.resolve([]);
}
