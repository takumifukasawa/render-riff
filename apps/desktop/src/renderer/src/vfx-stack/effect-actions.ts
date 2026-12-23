/**
 * G3-6 (plan g3-vfx-stack-ui.md "ステージごとのレイアウト", "エンティティごとの値とエフェクトファイル"):
 * the VFX panel's file actions, the window side passed in as plain functions (vitest
 * `effect-actions.test.ts`):
 * - "New custom module…" (`[+]` of Initialize / Update): `vfx/<name>.glsl` from the template
 *   (`DEFAULT_VFX_MODULE_GLSL`, through the sketch load that creates a missing file and never
 *   overwrites one), ONE apply that adds it to the stack, then its `vfxModule.<name>` function
 *   registered (the Code panel lists it). A refused add moves the new file to the trash again.
 * - "Duplicate as…" (`⋯`): ONE `vfx.create {name, from: <shown effect>}` (module files shared), the
 *   selected entity's `particles.lane` moved to the copy (one scene undo step), the copy shown.
 * - "Open file": the effect file shown in the OS file manager through the Project panel's reveal
 *   (main's `shell.showItemInFolder`; no OS dialog).
 * VI2: also `writeEffectParams`, the Inspector's "Write to effect file" of one entity's param (or
 * the three of a colour, VO1).
 */
import type { Scene } from '@render-riff/scene';
import type { ProjectFileResult, ProjectFileTarget } from '../../../shared/project-files';
import { isVfxModuleFile } from '../functions/function-table';
import { DEFAULT_VFX_MODULE_GLSL, effectIdOfLane } from '@render-riff/features';
import type { VfxApplyApiResult, VfxGetResult } from '../../../shared/api/methods-vfx';
import type { VfxCallReply, VfxCallRequest } from '../host/protocol';
import { STACK_STAGES, createStackOps } from './model';
import { narrowStackDoc, openVfxEffect, type VfxStackStore } from './store';

/** The `[+]` Combobox entry that creates a module file. */
export const NEW_MODULE_CHOICE = 'New custom module…';

/** The sketch folder of effect and module files. */
const VFX_DIR = 'vfx';

const EFFECT_NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;

/** Why `name` cannot be a new effect (null: it can). `taken`: the effects there are. */
export function effectNameProblem(name: string, taken: readonly string[]): string | null {
  if (!EFFECT_NAME_RE.test(name)) return 'A letter, then letters, digits or _ (32 at most)';
  if (taken.includes(name)) return `${name} exists`;
  return null;
}

/** Why `name` cannot be a new module file `vfx/<name>.glsl` (null: it can). */
export function moduleNameProblem(name: string, files: readonly string[]): string | null {
  if (!EFFECT_NAME_RE.test(name) || !isVfxModuleFile(`${name}.glsl`))
    return 'A letter, then letters, digits or _ (32 at most)';
  if (files.includes(`${name}.glsl`)) return `vfx/${name}.glsl exists`;
  return null;
}

export type Done = { ok: true; name: string } | { ok: false; reason: string };

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export type NewModuleDeps = {
  sketch: {
    list(name: string): Promise<string[]>;
    load(name: string, file?: string, fallback?: string): Promise<string>;
  };
  /** Register the module's function (the Code panel's list). */
  register: (file: string) => void;
  /** Add the module to the stack (one apply); false = refused. */
  add: (file: string) => Promise<boolean>;
  /** Remove `vfx/<file>` again (a refused add: no orphan file, the name stays free). */
  discard: (file: string) => Promise<void>;
};

/**
 * Create `vfx/<name>.glsl` from the template, add it to the stack, then list its function. A
 * refused (or failed) add removes the new file again, so the same name can be tried again
 * (G-R2: before, the file stayed and `moduleNameProblem` refused the name).
 */
export async function createCustomModule(d: NewModuleDeps, name: string): Promise<Done> {
  let file: string | null = null;
  try {
    const files = await d.sketch.list(VFX_DIR);
    const problem = moduleNameProblem(name, files);
    if (problem) return { ok: false, reason: problem };
    // the load creates a missing file from the fallback (never overwrites one)
    await d.sketch.load(VFX_DIR, `${name}.glsl`, DEFAULT_VFX_MODULE_GLSL);
    file = `${name}.glsl`;
    if (!(await d.add(file))) return await undo(d, file, 'the stack refused it');
    d.register(file);
    return { ok: true, name: file };
  } catch (e) {
    return file === null ? { ok: false, reason: errText(e) } : await undo(d, file, errText(e));
  }
}

async function undo(d: NewModuleDeps, file: string, why: string): Promise<Done> {
  try {
    await d.discard(file);
    return { ok: false, reason: `vfx/${file} not added (${why}); the file was removed` };
  } catch (e) {
    return {
      ok: false,
      reason: `vfx/${file} not added (${why}), and removing it failed: ${errText(e)}`,
    };
  }
}

/**
 * Copy the shown effect to `name` (one `vfx.create`), point `retarget` (the selected entity's
 * lane, when it ran the shown effect) at the copy and show it.
 */
export async function duplicateVfxEffect(
  s: VfxStackStore,
  name: string,
  retarget: (from: string, to: string) => void,
): Promise<Done> {
  const from = s.state.name;
  if (from === null) return { ok: false, reason: 'No effect shown' };
  try {
    const r = await s.io.call({ method: 'create', params: { name, from } });
    if (!r.ok) return { ok: false, reason: r.error.message };
    retarget(from, name);
    openVfxEffect(s, name);
    return { ok: true, name };
  } catch (e) {
    return { ok: false, reason: errText(e) };
  }
}

/** The scene path of entity `entity`'s `particles.lane` (null: no particles component). */
export function particlesLanePath(entity: Scene['entities'][number]): string[] | null {
  const c = entity.components.find((x) => x.type === 'particles');
  return c ? ['components', c.id, 'data', 'lane'] : null;
}

/**
 * Duplicate as…'s lane move: the one selected entity, when it runs effect `from` (its id and the
 * lane's path); null = nothing to move (the copy is only created and shown).
 */
export function laneToRetarget(
  scene: Scene | null | undefined,
  selected: readonly { kind: string; id: string }[],
  from: string,
): { id: string; path: string[] } | null {
  if (!scene || selected.length !== 1 || selected[0]!.kind !== 'entity') return null;
  const e = scene.entities.find((x) => x.id === selected[0]!.id);
  const path = e ? particlesLanePath(e) : null;
  if (!e || !path) return null;
  const c = e.components.find((x) => x.type === 'particles');
  const lane = c?.data['lane'];
  return typeof lane === 'string' && effectIdOfLane(lane) === from ? { id: e.id, path } : null;
}

/**
 * Set the params `values` of module `module` in effect file `name` (`what`: their name in the
 * history label): one `vfx.apply` (one step of the effect's own
 * history). Works without the VFX panel. Returns why it was not written (null: written). Params
 * of which one is bound in the file meanwhile are left alone (it has no literal value to set).
 */
export async function writeEffectParams(
  call: (req: VfxCallRequest) => Promise<VfxCallReply>,
  name: string,
  module: string,
  values: Readonly<Record<string, number | boolean | string>>,
  what: string,
): Promise<string | null> {
  try {
    const got = await call({ method: 'get', params: { name } });
    if (!got.ok) return got.error.message;
    const get = got.result as VfxGetResult;
    const doc = get.status === 'ok' ? narrowStackDoc(get.effect) : null;
    if (!doc) return 'the effect file does not validate';
    const stage = STACK_STAGES.find((s) => doc[s].some((m) => m.id === module));
    if (!stage) return `the effect has no module ${module}`;
    const inFile = doc[stage].find((m) => m.id === module)!.params;
    const bound = Object.keys(values).find((param) => typeof inFile?.[param] === 'object');
    if (bound !== undefined) return `${module}.${bound} is bound in the effect file`;
    const edit = createStackOps([]).setParams(doc, stage, module, values, what)!;
    const r = await call({
      method: 'apply',
      params: { name, ops: edit.ops, label: edit.label },
    });
    if (!r.ok) return r.error.message;
    const result = r.result as VfxApplyApiResult;
    return result.status === 'failed' ? (result.errors[0] ?? 'the apply failed') : null;
  } catch (e) {
    return errText(e);
  }
}

/** Show `vfx/<name>.vfx.json` in the file manager (the Project panel's reveal). */
export async function revealEffectFile(
  reveal: ((t: ProjectFileTarget) => Promise<ProjectFileResult>) | undefined,
  name: string,
): Promise<string | null> {
  if (!reveal) return 'Not available in this window';
  try {
    const r = await reveal({ scope: 'project', path: `${VFX_DIR}/${name}.vfx.json` });
    return r.ok ? null : r.reason;
  } catch (e) {
    return errText(e);
  }
}
