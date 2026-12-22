/**
 * G3-6 (plan g3-vfx-stack-ui.md "ステージごとのレイアウト", "エンティティごとの値とエフェクトファイル"):
 * the VFX panel's file actions, the window side passed in as plain functions (vitest
 * `effect-actions.test.ts`):
 * - "New custom module…" (`[+]` of Initialize / Update): `vfx/<name>.glsl` from the template
 *   (`DEFAULT_VFX_MODULE_GLSL`, through the sketch load that creates a missing file and never
 *   overwrites one), its `vfxModule.<name>` function registered (the Code panel lists it), then ONE
 *   apply that adds it to the stack.
 * - "Duplicate as…" (`⋯`): ONE `vfx.create {name, from: <shown effect>}` (module files shared), the
 *   selected entity's `particles.lane` moved to the copy (one scene undo step), the copy shown.
 * - "Open file": the effect file shown in the OS file manager through the Project panel's reveal
 *   (main's `shell.showItemInFolder`; no OS dialog).
 */
import type { Scene } from '@render-riff/scene';
import type { ProjectFileResult, ProjectFileTarget } from '../../../shared/project-files';
import { isVfxModuleFile } from '../functions/function-table';
import { DEFAULT_VFX_MODULE_GLSL } from '@render-riff/features';
import { openVfxEffect, type VfxStackStore } from './store';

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
};

/** Create `vfx/<name>.glsl` from the template, list its function, add it to the stack. */
export async function createCustomModule(d: NewModuleDeps, name: string): Promise<Done> {
  try {
    const files = await d.sketch.list(VFX_DIR);
    const problem = moduleNameProblem(name, files);
    if (problem) return { ok: false, reason: problem };
    const file = `${name}.glsl`;
    // the load creates a missing file from the fallback (never overwrites one)
    await d.sketch.load(VFX_DIR, file, DEFAULT_VFX_MODULE_GLSL);
    d.register(file);
    if (!(await d.add(file)))
      return { ok: false, reason: `vfx/${file} was created, but the stack refused it` };
    return { ok: true, name: file };
  } catch (e) {
    return { ok: false, reason: errText(e) };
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
  return c?.data['lane'] === from ? { id: e.id, path } : null;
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
