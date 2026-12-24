/**
 * RD1 (M3): the compiled modules the output's effects run now, which the compile record never drops
 * (`createCompileRecord`): those of the stage-3 lanes' effects, of the `freeParticles` lanes, and of
 * the effect documents (the files an export ships, also after a rebuild that failed).
 */
import type { CustomModules } from '@render-riff/vfx';
import { laneEffectModules } from '../../stage3/vfx/active-layer';
import type { VfxDocs } from '../../stage3/vfx/vfx-docs';
import { freeLaneRun } from '../free-particles-source';

export function modulesInUse(docs: Pick<VfxDocs, 'files'> | null): CustomModules[] {
  return [
    ...laneEffectModules(),
    freeLaneRun().modules,
    ...[...(docs?.files.values() ?? [])].map((d) => d.modules),
  ];
}
