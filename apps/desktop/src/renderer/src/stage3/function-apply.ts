/**
 * Engine-side apply of the stage-3 editable functions (VFX custom module files, field `fieldUpdate`) and
 * the loaders of their saved sources. Output window only (T411): the editor's registry
 * (editor/functions/app-functions.ts) routes through the protocol instead.
 */
import type { SketchApi } from '../../../shared/preload-api';
import {
  FIELD_FUNCTION_ID,
  fieldFunction,
  mappedFunction,
  setFunctionFiles,
  toResult,
  vfxModuleFileOf,
  type FunctionRoute,
} from '../editor/functions/app-functions';
import type { EditorDiagnostic } from '../editor/diagnostics';
import { applyFieldUpdate, seedFieldSource } from './field/active-field';
import { editorLaneEffects } from '../../../shared/lane-config';
import { seedLaneEffect } from './vfx/active-layer';
import { loadLaneEffectFiles } from './vfx/lane-effects';
import { moduleDiagnostics } from './vfx/module-files';
import { getVfxDocs } from './vfx/vfx-docs-boot';
import { applyModuleText, type VfxDocs } from './vfx/vfx-docs';

let moduleRevision = 0;

/**
 * G2a-2: apply the editor's text of a VFX custom module function (`vfxModule.<name>`): every
 * effect naming `vfx/<name>.glsl` is checked with it and its lanes rebuilt (`applyModuleText`).
 * null = not a module function id. Queued while this window has no effect documents.
 */
export async function applyVfxModuleFunction(
  id: string,
  text: string,
  docs: VfxDocs | null = getVfxDocs(),
): Promise<{
  revision: number;
  status: 'applied' | 'compile-failed';
  diagnostics: EditorDiagnostic[];
} | null> {
  const file = vfxModuleFileOf(id);
  if (file === null || docs === null) return null;
  const r = await applyModuleText(docs, file, text);
  const revision = ++moduleRevision;
  if (r.errors.length > 0)
    return {
      revision,
      status: 'compile-failed',
      diagnostics: moduleDiagnostics(file, text, r.errors),
    };
  return { revision, status: 'applied', diagnostics: [] };
}

/** Apply module / field edits in this page (queued while their stage-3 runtime is closed). */
export const directRoute: FunctionRoute = async (id, text) => {
  if (id === FIELD_FUNCTION_ID) return toResult(await applyFieldUpdate(text));
  const m = await applyVfxModuleFunction(id, text);
  if (m !== null) return { status: m.status, diagnostics: m.diagnostics };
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
 * G0d: read every lane's effect file `vfx/<id>.vfx.json` (copied from the built-in when missing)
 * with its custom module files (G2a) and hand them to the running layer. The old lane
 * `vfx-<lane>/update.glsl` files are not read any more: one left in a project is named in a
 * warning (`retiredLaneUpdateFiles`).
 */
export async function loadLaneSources(api: SketchApi | undefined, config = editorLaneEffects()) {
  if (!api) return;
  await loadLaneEffectFiles(api.load.bind(api), config, seedLaneEffect);
  await loadFunctionFiles(api);
  for (const msg of await retiredLaneUpdateFiles(api, config)) console.warn(msg);
}

/**
 * G2a-2: an older project's lane `update` files (`sketches/vfx-<lane>/update.glsl`, the removed
 * `vfx.<lane>.update` functions) no longer run and are not migrated (the old `update()` returned
 * an acceleration; a custom module file is a different shape and the effect's update stack must
 * name it). One message per file still there, saying how to move its code.
 */
export async function retiredLaneUpdateFiles(
  api: Pick<SketchApi, 'list'>,
  config = editorLaneEffects(),
): Promise<string[]> {
  const out: string[] = [];
  for (const { effect } of config.lanes) {
    const files = await api.list(`vfx-${effect}`).catch(() => [] as string[]);
    if (!files.includes('update.glsl')) continue;
    out.push(
      `[vfx] sketches/vfx-${effect}/update.glsl no longer runs (the lane update function was ` +
        `replaced by custom module files): copy its update() into a module file ` +
        `vfx/<name>.glsl (void module(inout Particle particle, inout Ctx ctx, float time, ` +
        `float deltaTime) { particle.velocity.xyz += update(...) * deltaTime; }) and name it in ` +
        `the update stack of vfx/${effect}.vfx.json`,
    );
  }
  return out;
}
