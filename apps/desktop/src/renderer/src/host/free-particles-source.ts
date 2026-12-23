/**
 * FU2 (docs/plans/completed/free-particles-unify.md): the one source of what a stage-3 lane of effect
 * `freeParticles` runs: the definition and the acceleration module of the last apply that went
 * live (`goLiveFreeEffect`, free-particles-effect.ts), both of the same apply. None yet = the
 * shipped effect with the module compiled at build time (the Engine's built-in lane), so a page
 * needs no compile for it. The lanes never read the project's files for this effect: the module
 * file's text is not the applied one.
 *
 * VX1c: `modules` also holds what the effect document needs besides the acceleration (other module
 * files, `{expr}` params), as compiled when the document was checked.
 */
import {
  DEFAULT_FREE_ACCELERATION,
  FREE_ACCELERATION_ENTRY,
  FREE_ACCELERATION_MODULE_FILE,
  FREE_PARTICLES_VFX,
  accelerationModuleSource,
  customModuleRefs,
  loadCustomModules,
  type CompiledVfxModule,
  type CustomModules,
  type EffectDef,
} from '@render-riff/vfx';
import defaultModule from '../fixtures/free-acceleration-default.json';

export type FreeLaneRun = { readonly def: EffectDef; readonly modules: CustomModules };

/**
 * The effect's modules for acceleration text `text` and its compiled module file: `modules` (the
 * document's others, VX1c) with the acceleration entry on that text. An entry of that id on
 * another file is the document's own module and stays.
 */
export function freeModulesOf(
  text: string,
  compiled: CompiledVfxModule,
  modules: CustomModules = new Map(),
): CustomModules {
  const own = modules.get(FREE_ACCELERATION_ENTRY);
  if (own && own.path !== FREE_ACCELERATION_MODULE_FILE) return modules;
  return new Map([
    ...modules,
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

/**
 * VX1c (the web player): the modules of effect document `doc` with the acceleration compiled at build
 * time in the acceleration entry, which is neither read nor compiled.
 */
export async function loadFreeModules(
  doc: unknown,
  read: (path: string) => Promise<string>,
  compile: (id: string, source: string) => Promise<CompiledVfxModule>,
): Promise<{ modules: CustomModules; errors: string[] }> {
  const shipped = SHIPPED.modules.get(FREE_ACCELERATION_ENTRY)!;
  const refs = customModuleRefs(doc).filter((r) => r.path === FREE_ACCELERATION_MODULE_FILE);
  const free = refs.some((r) => r.id === FREE_ACCELERATION_ENTRY);
  const onlyFree = free && refs.length === 1;
  const r = await loadCustomModules(
    doc,
    (path) =>
      onlyFree && path === FREE_ACCELERATION_MODULE_FILE
        ? Promise.resolve(shipped.source)
        : read(path),
    (id, source) =>
      free && id === FREE_ACCELERATION_ENTRY
        ? Promise.resolve(shipped.compiled)
        : compile(id, source),
  );
  if (free) r.modules.set(FREE_ACCELERATION_ENTRY, shipped);
  return r;
}

/** What a `freeParticles` lane runs now. */
export const freeLaneRun = (): FreeLaneRun => live;

/** An apply went live (null: back to the shipped effect). */
export function setFreeLaneRun(run: FreeLaneRun | null): void {
  live = run ?? SHIPPED;
}
