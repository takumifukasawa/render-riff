/**
 * DA1: effect files `vfx/<id>.vfx.json` in a Rename of the Project panel. A scene names an effect by
 * its id (`particles.lane`), and the file says its own id inside, so both follow a new name.
 *
 * The free particles are the exception: scenes name them `free-particles`, and the app reads their
 * file under one fixed name, so that name can be neither left nor taken.
 *
 * Live params are `vfx.<entity id>.*`, so a rename changes none of them. Only a binding from before
 * scene version 8 names the effect there (main/project-files-effect-bindings.ts). Pure.
 */
import { FREE_PARTICLES_EFFECT_ID, FREE_PARTICLES_LANE_ID } from '@render-riff/features';
import { primaryData, primaryType, type Entity } from '@render-riff/scene';

/** The folder of the effect files and their custom module files. */
export const VFX_FOLDER = 'vfx';
export const EFFECT_SUFFIX = '.vfx.json';

/** As packages/vfx `effectIdOfFile` (the editor does not load that package; a test compares them). */
const EFFECT_ID_RE = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;

export const EFFECT_PATH_RULE = `${VFX_FOLDER}/<a letter, then letters, digits or _; 32 at most>${EFFECT_SUFFIX}`;

export const effectPath = (id: string): string => `${VFX_FOLDER}/${id}${EFFECT_SUFFIX}`;

/** `vfx/<id>.vfx.json`; returns the id, or null. */
export function effectIdOfPath(path: string): string | null {
  if (!path.startsWith(`${VFX_FOLDER}/`) || !path.endsWith(EFFECT_SUFFIX)) return null;
  const id = path.slice(VFX_FOLDER.length + 1, -EFFECT_SUFFIX.length);
  return EFFECT_ID_RE.test(id) ? id : null;
}

/** The effect id a particles entity names (undefined: another entity, or the free particles). */
export function effectRefOf(e: Entity): string | undefined {
  if (primaryType(e) !== 'particles') return undefined;
  const lane = primaryData(e)?.['lane'];
  return typeof lane === 'string' && lane !== FREE_PARTICLES_LANE_ID ? lane : undefined;
}

/** Why the effect file `from` cannot get the path `to`, or null. */
export function effectRenameProblem(from: string, to: string): string | null {
  const free = effectPath(FREE_PARTICLES_EFFECT_ID);
  if (from === free) return `it is the effect of the free particles, which the app reads there`;
  if (to === free) return `${free} is the effect of the free particles: choose another name`;
  return effectIdOfPath(to) === null ? `an effect file must be ${EFFECT_PATH_RULE}` : null;
}
