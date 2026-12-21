/**
 * G0d (plan f4-node-graph Q-G1 (a)): the lanes' effect files. When the stage-3 view opens, every
 * lane of the lane config reads `vfx/<effect id>.vfx.json` from the project. "First use" of a
 * built-in = a lane references it and the project has no such file: the sketch load creates the
 * file from the shipped text (packages/vfx `builtinEffectFile`), and only then (it writes on
 * ENOENT, never over an existing file). From then on the project's copy is the effect: app
 * updates do not change it. A file that does not validate is reported (file name + module id)
 * and the lane keeps running the built-in. Files are read once per view open; watching them is
 * G1c.
 */
import {
  BUILTIN_EFFECTS,
  VFX_EFFECTS_DIR,
  builtinEffectFile,
  effectFileName,
  parseEffectFile,
  type EffectDef,
} from '@render-riff/vfx';
import type { LaneConfig } from '@render-riff/features';
import type { SketchApi } from '../../../../shared/preload-api';

/** Read (and on first use copy) every lane's effect file; `seed` gets each valid definition. */
export async function loadLaneEffectFiles(
  load: SketchApi['load'],
  config: LaneConfig,
  seed: (laneId: string, def: EffectDef) => void,
  warn: (msg: string) => void = (m) => console.warn(m),
): Promise<void> {
  await Promise.all(
    config.lanes.map(async ({ effect }) => {
      const builtin = builtinEffectFile(effect);
      if (!builtin) return; // the lane config lists built-ins only until G1d
      let text: string;
      try {
        text = await load(VFX_EFFECTS_DIR, builtin.file, builtin.text);
      } catch (e) {
        warn(`[vfx] cannot read ${VFX_EFFECTS_DIR}/${builtin.file}: ${String(e)}`);
        return;
      }
      const r = parseEffectFile(builtin.file, text);
      if (r.ok) seed(effect, r.def);
      else warn(`[vfx] ${r.errors.join('\n')}\n(lane ${effect} keeps the built-in effect)`);
    }),
  );
}

/**
 * G1d: read the project's effect file `vfx/<name>.vfx.json` for a scene entity that names an
 * effect that is not a built-in (a user effect: never created here). `seed` gets the definition;
 * a missing or invalid file is a warning (the entity runs no lane).
 */
export async function loadEffectFile(
  load: SketchApi['load'],
  name: string,
  seed: (effectId: string, def: EffectDef) => void,
  warn: (msg: string) => void = (m) => console.warn(m),
): Promise<boolean> {
  let file: string;
  try {
    file = effectFileName(name);
  } catch (e) {
    warn(`[vfx] particles lane "${name}": ${String(e)} (no lane for it)`);
    return false;
  }
  let text: string;
  try {
    text = await load(VFX_EFFECTS_DIR, file);
  } catch (e) {
    warn(`[vfx] cannot read ${VFX_EFFECTS_DIR}/${file}: ${String(e)} (no lane for it)`);
    return false;
  }
  const r = parseEffectFile(file, text);
  if (!r.ok) {
    warn(`[vfx] ${r.errors.join('\n')}\n(no lane for effect ${name})`);
    return false;
  }
  seed(name, r.def);
  return true;
}

const withoutUserUpdate = (def: EffectDef): string =>
  JSON.stringify({ ...def, userUpdate: undefined });

/**
 * Whether `def` differs from the built-in of the same id, ignoring `userUpdate` (the lane's
 * `update` source is its own file, `vfx-<lane>/update.glsl`, until G2a makes it a module). A new
 * layer builds its lanes from the built-ins, so an untouched copy needs no rebuild.
 */
export function effectDiffersFromBuiltin(def: EffectDef): boolean {
  const builtin = BUILTIN_EFFECTS.get(def.id);
  return !builtin || withoutUserUpdate(def) !== withoutUserUpdate(builtin);
}
