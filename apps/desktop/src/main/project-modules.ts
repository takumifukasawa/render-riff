/**
 * F5-6 (plan f5-iphone-control "拡張の付け外し"): main reads and switches the project's plugin
 * modules (`settings.modules` of `<project>/project.json`, packages/scene module-config). Read:
 * fresh from the file; no file or an unusable one lists every plugin on (as the scripts see it).
 * Write (`updateProjectSettings`, serialised with the Rename and the Look edits): the file is read
 * again, only `settings.modules` changes (everything else in the file is kept; a project without
 * the file gets one), the file is replaced atomically, and then main's module gate is updated, so the panels, header chips and
 * main's services follow at once (decision 0042 §5). The Inspector switches and the API's
 * `modules.set` both come here. Not an undo step (a file setting, like the Window settings).
 */
import {
  createBuiltinModuleRegistry,
  moduleSetProblem,
  withModuleEnabled,
  type ModuleInfo,
} from '@render-riff/scene';
import type { ModulesSetAnswer } from '../shared/api/methods-modules';
import { moduleListOfConfig, setModuleGateConfig, type ModuleGate } from './module-gate';
import { readProject, updateProjectSettings } from './project-function-files';

/** The module list after the call, whether project.json was rewritten, why not (null: ok). */
export type ProjectModulesSet = ModulesSetAnswer;

/** The raw `settings.modules` (undefined: absent, no project.json, or unusable). */
async function readRawModules(root: string): Promise<unknown> {
  try {
    const r = await readProject(root);
    return r.ok ? r.project.settings['modules'] : undefined;
  } catch {
    return undefined;
  }
}

/** Every module with its state as project.json has it now. */
export async function listProjectModules(root: string): Promise<ModuleInfo[]> {
  return moduleListOfConfig(await readRawModules(root));
}

/** Switch plugin `name` on or off in project.json, then the gate (see the file comment). */
export async function setProjectModule(
  root: string,
  gate: ModuleGate,
  name: string,
  enabled: boolean,
): Promise<ProjectModulesSet> {
  const refused = moduleSetProblem(createBuiltinModuleRegistry(), name);
  if (refused) return { modules: await listProjectModules(root), changed: false, problem: refused };
  let changed = false;
  let next: unknown;
  const { settings, problem } = await updateProjectSettings(root, (cur) => {
    const raw = cur['modules'];
    next = withModuleEnabled(raw, name, enabled);
    changed = JSON.stringify(next) !== JSON.stringify(raw);
    if (!changed) return cur;
    const out = { ...cur };
    if (next === undefined) delete out['modules'];
    else out['modules'] = next;
    return out;
  });
  // `settings` = what the file has now (also when the write failed)
  const modules = moduleListOfConfig(settings['modules']);
  if (problem !== null) return { modules, changed: false, problem };
  setModuleGateConfig(gate, next);
  return { modules, changed, problem: null };
}
