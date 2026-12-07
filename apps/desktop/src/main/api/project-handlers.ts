/**
 * Main's handler of `project.writeTypes` (SB04, decision 0022 E): rewrites the project's type
 * definitions through the app's one writer (`main/script-types.ts`). Plain Node, no Electron.
 */
import type { ProjectWriteTypesResult } from '../../shared/api/methods-project';
import { createApiError } from '../../shared/api/protocol';
import { registerMainApiHandler, type ApiRouter } from './router';

export type ProjectHandlerDeps = {
  writeTypes: () => Promise<ProjectWriteTypesResult>;
};

export function registerProjectHandlers(r: ApiRouter, deps: ProjectHandlerDeps): void {
  registerMainApiHandler(r, 'project.writeTypes', async () => {
    try {
      return await deps.writeTypes();
    } catch (e) {
      throw createApiError('internal', `could not write the type definitions: ${String(e)}`);
    }
  });
}
