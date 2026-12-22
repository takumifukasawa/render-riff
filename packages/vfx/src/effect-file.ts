/**
 * G0d (decision 0043 #1): an effect is a project file `vfx/<id>.vfx.json` holding one `EffectDef`
 * (schema v2, or v1 converted by `validateEffect`). The file name is the effect id: the lane config
 * (and from G1d the scene) refers to an effect by it, and `id` inside the file must match.
 * Every error starts with `vfx/<file>: `; errors about a module go on with `<stage>.<module id>: `
 * (`validateEffect`), so a broken file names both the file and the module.
 */
import { FREE_PARTICLES_EFFECT_ID } from '@render-riff/features';
import type { BlockDef } from './blocks';
import type { CustomModules } from './custom-module';
import { validateEffect, type EffectDef } from './schema';

/** The project folder of effect files. */
export const VFX_EFFECTS_DIR = 'vfx';
export const EFFECT_FILE_SUFFIX = '.vfx.json';

/** An effect id (`schema.ts` ID_RE): also the file name stem. */
const EFFECT_ID_RE = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;

/** `<id>.vfx.json` (throws on an invalid effect id). */
export function effectFileName(id: string): string {
  if (!EFFECT_ID_RE.test(id)) throw new Error(`invalid effect id ${JSON.stringify(id)}`);
  return `${id}${EFFECT_FILE_SUFFIX}`;
}

/** The effect id of a file name `<id>.vfx.json`, or null. */
export function effectIdOfFile(file: string): string | null {
  if (!file.endsWith(EFFECT_FILE_SUFFIX)) return null;
  const id = file.slice(0, -EFFECT_FILE_SUFFIX.length);
  return EFFECT_ID_RE.test(id) ? id : null;
}

export type EffectFileResult = { ok: true; def: EffectDef } | { ok: false; errors: string[] };

/**
 * FU1: a `freeParticles` document whose render stack is the one shipped before `OutputFreePoint`
 * (`[{"id": "out", "module": "OutputPoint"}]`, nothing changed in it) with today's render module,
 * so its lanes look like the free particles; any other document is returned as it is (the same
 * object). Reading only: the file keeps its text. FU2: the effect documents show it this way too.
 */
export function readOldFreeRender(doc: unknown): unknown {
  if (typeof doc !== 'object' || doc === null) return doc;
  const { id, render } = doc as Record<string, unknown>;
  if (id !== FREE_PARTICLES_EFFECT_ID || !Array.isArray(render) || render.length !== 1) return doc;
  const { enabled = true, params = {}, ...entry } = (render[0] ?? {}) as Record<string, unknown>;
  const shipped =
    enabled === true &&
    JSON.stringify(params) === '{}' &&
    Object.keys(entry).length === 2 &&
    entry['id'] === 'out' &&
    entry['module'] === 'OutputPoint';
  return shipped ? { ...doc, render: [{ id: 'out', module: 'OutputFreePoint' }] } : doc;
}

/** Parse and validate the text of effect file `file` (a name inside `vfx/`). */
export function parseEffectFile(
  file: string,
  text: string,
  blocks?: ReadonlyMap<string, BlockDef>,
  modules?: CustomModules,
): EffectFileResult {
  const at = (m: string): string => `${VFX_EFFECTS_DIR}/${file}: ${m}`;
  const id = effectIdOfFile(file);
  if (id === null)
    return {
      ok: false,
      errors: [
        at(
          `an effect file is named <id>${EFFECT_FILE_SUFFIX} (id: ${EFFECT_ID_RE.source.slice(1, -1)})`,
        ),
      ],
    };
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    return { ok: false, errors: [at(`not JSON: ${(e as Error).message}`)] };
  }
  const r = validateEffect(readOldFreeRender(json), blocks, modules);
  if (!r.ok) return { ok: false, errors: r.errors.map(at) };
  const def = r.effect.def;
  if (def.id !== id)
    return {
      ok: false,
      errors: [at(`id: ${JSON.stringify(def.id)} differs from the file name (expected "${id}")`)],
    };
  return { ok: true, def };
}
