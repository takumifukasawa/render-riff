/**
 * F5-6 (plan f5-iphone-control "拡張の付け外し"): main reads and switches the project's plugin
 * modules (`settings.modules` of `<project>/project.json`, packages/scene module-config). Read:
 * fresh from the file; no file or an unusable one lists every plugin on (as the scripts see it).
 * Write: under `withProjectFileLock` (shared with the Rename and the Look edits) the file is read
 * again, only `settings.modules` changes (the name and the other settings are kept), the file is
 * replaced atomically, and then main's module gate is updated, so the panels, header chips and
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
import { newProject, projectNameFromFolder, serializeProjectFile } from '../shared/project';
import { moduleListOfConfig, setModuleGateConfig, type ModuleGate } from './module-gate';
import { readProject, withProjectFileLock, writeProjectFile } from './project-function-files';

/** The module list after the call, whether project.json was rewritten, why not (null: ok). */
export type ProjectModulesSet = ModulesSetAnswer;

const isMissing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT';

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
  return withProjectFileLock(async () => {
    let project;
    try {
      const r = await readProject(root);
      if (!r.ok) {
        return {
          modules: moduleListOfConfig(undefined),
          changed: false,
          problem: `project.json is unusable (${r.problem})`,
        };
      }
      project = r.project;
    } catch (e) {
      if (!isMissing(e)) {
        const problem = e instanceof Error ? e.message : String(e);
        return { modules: moduleListOfConfig(undefined), changed: false, problem };
      }
      // a project without project.json (every plugin on): the switch creates the file
      project = newProject(projectNameFromFolder(root));
    }
    const raw = project.settings['modules'];
    const next = withModuleEnabled(raw, name, enabled);
    const changed = JSON.stringify(next) !== JSON.stringify(raw);
    try {
      if (changed) {
        const settings = { ...project.settings };
        if (next === undefined) delete settings['modules'];
        else settings['modules'] = next;
        await writeProjectFile(root, serializeProjectFile({ ...project, settings }));
      }
    } catch (e) {
      const problem = e instanceof Error ? e.message : String(e);
      return { modules: moduleListOfConfig(raw), changed: false, problem };
    }
    setModuleGateConfig(gate, next);
    return { modules: moduleListOfConfig(next), changed, problem: null };
  });
}
