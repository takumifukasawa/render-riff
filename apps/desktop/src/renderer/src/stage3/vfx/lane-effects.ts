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
  FREE_PARTICLES_EFFECT_ID,
  VFX_EFFECTS_DIR,
  builtinEffectFile,
  effectFileName,
  parseEffectFile,
  type CustomModules,
  type EffectDef,
} from '@render-riff/vfx';
import type { LaneConfig } from '@render-riff/features';
import type { SketchApi } from '../../../../shared/preload-api';
import { effectModulesLoader, type EffectModulesLoader } from './module-files';

type Seed = (effectId: string, def: EffectDef, modules: CustomModules) => void;

/**
 * Parse effect file `file` with its custom module files (G2a: read + compiled first). Errors are
 * the module files' read errors and the file's validation errors.
 */
async function parseWithModules(
  file: string,
  text: string,
  loadModules: EffectModulesLoader,
): Promise<{ ok: true; def: EffectDef; modules: CustomModules } | { ok: false; errors: string[] }> {
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    // parseEffectFile reports it
  }
  const m = await loadModules(json);
  const r = parseEffectFile(file, text, undefined, m.modules);
  if (!r.ok) return { ok: false, errors: [...m.errors, ...r.errors] };
  return { ok: true, def: r.def, modules: m.modules };
}

/** Read (and on first use copy) every lane's effect file; `seed` gets each valid definition. */
export async function loadLaneEffectFiles(
  load: SketchApi['load'],
  config: LaneConfig,
  seed: Seed,
  warn: (msg: string) => void = (m) => console.warn(m),
  loadModules: EffectModulesLoader = effectModulesLoader(load),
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
      const r = await parseWithModules(builtin.file, text, loadModules);
      if (r.ok) seed(effect, r.def, r.modules);
      else warn(`[vfx] ${r.errors.join('\n')}\n(lane ${effect} keeps the built-in effect)`);
    }),
  );
}

/**
 * G1d: read the project's effect file `vfx/<name>.vfx.json` for a scene entity that names an
 * effect that is not a built-in (a user effect: never created here). `seed` gets the definition;
 * a missing or invalid file is a warning (the entity runs no lane). FU2: never reads the file of
 * `freeParticles` (its lanes run the applied acceleration, `host/free-particles-source.ts`).
 */
export async function loadEffectFile(
  load: SketchApi['load'],
  name: string,
  seed: Seed,
  warn: (msg: string) => void = (m) => console.warn(m),
  loadModules: EffectModulesLoader = effectModulesLoader(load),
): Promise<boolean> {
  if (name === FREE_PARTICLES_EFFECT_ID) return false;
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
  const r = await parseWithModules(file, text, loadModules);
  if (!r.ok) {
    warn(`[vfx] ${r.errors.join('\n')}\n(no lane for effect ${name})`);
    return false;
  }
  seed(name, r.def, r.modules);
  return true;
}

/**
 * Whether `def` differs from the built-in of the same id (a custom module file in its stacks
 * always differs, G2a). A new layer builds its lanes from the built-ins, so an untouched copy
 * needs no rebuild.
 */
export function effectDiffersFromBuiltin(def: EffectDef): boolean {
  const builtin = BUILTIN_EFFECTS.get(def.id);
  return !builtin || JSON.stringify(def) !== JSON.stringify(builtin);
}
