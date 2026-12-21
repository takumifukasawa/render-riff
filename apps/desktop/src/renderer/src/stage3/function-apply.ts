/**
 * Engine-side apply of the stage-3 editable functions (lane `update`s, field `fieldUpdate`) and
 * the loaders of their saved sources. Output window only (T411): the editor's registry
 * (editor/functions/app-functions.ts) routes through the protocol instead.
 */
import type { SketchApi } from '../../../shared/preload-api';
import {
  FIELD_FUNCTION_ID,
  fieldFunction,
  laneFunctions,
  mappedFunction,
  setFunctionFiles,
  toResult,
  type FunctionRoute,
} from '../editor/functions/app-functions';
import { applyFieldUpdate, seedFieldSource } from './field/active-field';
import { editorLaneEffects } from '../../../shared/lane-config';
import { applyLaneUpdate, seedLaneEffect, seedLaneSource } from './vfx/active-layer';
import { loadLaneEffectFiles } from './vfx/lane-effects';

const laneIdOf = (fnId: string): string | null =>
  fnId.startsWith('vfx.') && fnId.endsWith('.update')
    ? fnId.slice('vfx.'.length, -'.update'.length)
    : null;

/** Apply lane / field edits in this page (queued while their stage-3 runtime is closed). */
export const directRoute: FunctionRoute = async (id, text) => {
  if (id === FIELD_FUNCTION_ID) return toResult(await applyFieldUpdate(text));
  const lane = laneIdOf(id);
  if (lane !== null) return toResult(await applyLaneUpdate(lane, text));
  return { status: 'queued', diagnostics: null };
};

/** PB07 (Q130): the project's function file map, before a function's file is read. */
async function loadFunctionFiles(api: SketchApi): Promise<void> {
  try {
    setFunctionFiles(await api.functionFiles());
  } catch (e) {
    console.warn('[functions] cannot read the project function file map:', e);
  }
}

/** Read the saved `fieldUpdate.glsl` (created from the default when missing) for the open view. */
export async function loadFieldSource(api: SketchApi | undefined) {
  if (!api) return;
  await loadFunctionFiles(api);
  const fn = mappedFunction(fieldFunction());
  try {
    seedFieldSource(await api.load(fn.sketch, fn.file, fn.defaultText()));
  } catch (e) {
    console.warn(`[functions] cannot load ${fn.sketch}/${fn.file}:`, e);
  }
}

/**
 * Read every lane's saved `update.glsl` (created from the effect default when missing) and hand it
 * to the running layer, so a saved lane edit is live as soon as the stage-3 view opens. G0d: also
 * every lane's effect file `vfx/<id>.vfx.json` (copied from the built-in when missing).
 */
export async function loadLaneSources(api: SketchApi | undefined, config = editorLaneEffects()) {
  if (!api) return;
  await loadLaneEffectFiles(api.load.bind(api), config, seedLaneEffect);
  await loadFunctionFiles(api);
  await Promise.all(
    laneFunctions(config).map(async (fn) => {
      try {
        seedLaneSource(laneIdOf(fn.id)!, await api.load(fn.sketch, fn.file, fn.defaultText()));
      } catch (e) {
        console.warn(`[functions] cannot load ${fn.sketch}/${fn.file}:`, e);
      }
    }),
  );
}
