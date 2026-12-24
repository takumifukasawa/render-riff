/**
 * Main's handlers of `modules.list` / `modules.set` (F5-6): the same functions as the Inspector's
 * Modules switches (main/project-modules.ts: project.json under the project file lock, then the
 * module gate). Plain Node, no Electron.
 */
import { createBuiltinModuleRegistry, moduleSetProblem, type ModuleInfo } from '@render-riff/scene';
import type {
  ModulesListResult,
  ModulesSetAnswer,
  ModulesSetResult,
} from '../../shared/api/methods-modules';
import { createApiError } from '../../shared/api/protocol';
import type { ApiRouter } from './app-router';
import { registerMainApiHandler } from 'app-mcp-bridge/host';

export type ModulesHandlerDeps = {
  list: () => Promise<ModuleInfo[]>;
  set: (name: string, enabled: boolean) => Promise<ModulesSetAnswer>;
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function registerModulesHandlers(r: ApiRouter, deps: ModulesHandlerDeps): void {
  registerMainApiHandler(r, 'modules.list', async (): Promise<ModulesListResult> => ({
    modules: await deps.list(),
  }));
  registerMainApiHandler(r, 'modules.set', async (params): Promise<ModulesSetResult> => {
    const name = isRecord(params) ? params['name'] : undefined;
    const enabled = isRecord(params) ? params['enabled'] : undefined;
    if (typeof name !== 'string' || typeof enabled !== 'boolean')
      throw createApiError('invalid', 'modules.set takes {name: string, enabled: boolean}');
    // a name that cannot be switched is the caller's mistake; a file that cannot be written is not
    const refused = moduleSetProblem(createBuiltinModuleRegistry(), name);
    if (refused !== null) throw createApiError('invalid', refused);
    const a = await deps.set(name, enabled);
    if (a.problem !== null) throw createApiError('internal', `project.json: ${a.problem}`);
    return { modules: a.modules, changed: a.changed };
  });
}
