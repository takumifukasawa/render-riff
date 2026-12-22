/**
 * FU2 (docs/plans/completed/free-particles-unify.md): the one source of what a stage-3 lane of effect
 * `freeParticles` runs: the definition and the acceleration module of the last apply that went
 * live (`goLiveFreeEffect`, free-particles-effect.ts), both of the same apply. None yet = the
 * shipped effect with the module compiled at build time (the Engine's built-in lane), so a page
 * needs no compile for it. The lanes never read the project's files for this effect: the module
 * file's text is not the applied one.
 */
import {
  DEFAULT_FREE_ACCELERATION,
  FREE_ACCELERATION_ENTRY,
  FREE_ACCELERATION_MODULE_FILE,
  FREE_PARTICLES_VFX,
  accelerationModuleSource,
  type CompiledVfxModule,
  type CustomModules,
  type EffectDef,
} from '@render-riff/vfx';
import defaultModule from '../fixtures/free-acceleration-default.json';

export type FreeLaneRun = { readonly def: EffectDef; readonly modules: CustomModules };

/** The effect's module files for acceleration text `text` and its compiled module file. */
export function freeModulesOf(text: string, compiled: CompiledVfxModule): CustomModules {
  return new Map([
    [
      FREE_ACCELERATION_ENTRY,
      { path: FREE_ACCELERATION_MODULE_FILE, source: accelerationModuleSource(text), compiled },
    ],
  ]);
}

const SHIPPED: FreeLaneRun = {
  def: FREE_PARTICLES_VFX,
  modules: freeModulesOf(DEFAULT_FREE_ACCELERATION, defaultModule as unknown as CompiledVfxModule),
};

let live: FreeLaneRun = SHIPPED;

/** What a `freeParticles` lane runs now. */
export const freeLaneRun = (): FreeLaneRun => live;

/** An apply went live (null: back to the shipped effect). */
export function setFreeLaneRun(run: FreeLaneRun | null): void {
  live = run ?? SHIPPED;
}
