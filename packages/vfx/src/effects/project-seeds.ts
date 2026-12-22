/**
 * FX-FP: the effect files a project gets on first use, and the one place that maps the free
 * particles' lane id to their effect id.
 *
 * The lane-config built-ins (`BUILTIN_EFFECT_TABLE`) and the free particles (`freeParticles`,
 * G2c: the Engine's stage-1 lane as an ordinary effect, not a stage-3 lane of the table) are
 * copied into the project's `vfx/` the first time they are read (an existing file is never
 * overwritten), so `vfx.list` / `vfx.get` and the VFX panel edit them like any project effect.
 * The lane id <-> effect id mapping (`free-particles` <-> `freeParticles`) is packages/features
 * `effectIdOfLane` / `laneOfEffectId`, re-exported here.
 */
import { FREE_PARTICLES_EFFECT_ID } from '@render-riff/features';
import {
  FREE_ACCELERATION_MODULE,
  FREE_ACCELERATION_MODULE_FILE,
  FREE_PARTICLES_VFX,
} from './free-particles';
import { BUILTIN_EFFECTS, builtinEffectFile, type BuiltinEffectFile } from './index';

// the mapping lives in packages/features (the editor reads it without this package)
export { FREE_PARTICLES_EFFECT_ID, effectIdOfLane, laneOfEffectId } from '@render-riff/features';

const FREE_SEED: BuiltinEffectFile = {
  file: `${FREE_PARTICLES_EFFECT_ID}.vfx.json`,
  text: `${JSON.stringify(FREE_PARTICLES_VFX, null, 2)}\n`,
};

/** The effects a project gets a copy of on first use (built-ins in table order, then freeParticles). */
export const PROJECT_SEEDED_EFFECT_IDS: readonly string[] = [
  ...BUILTIN_EFFECTS.keys(),
  FREE_PARTICLES_EFFECT_ID,
];

/** The shipped file a project copy of effect `id` starts from; null when `id` has none. */
export function effectSeedFile(id: string): BuiltinEffectFile | null {
  return id === FREE_PARTICLES_EFFECT_ID ? FREE_SEED : builtinEffectFile(id);
}

/** The text a missing module file `vfx/<path>` of a seeded effect starts from (undefined: none). */
export function moduleSeedText(path: string): string | undefined {
  return path === FREE_ACCELERATION_MODULE_FILE ? FREE_ACCELERATION_MODULE : undefined;
}
