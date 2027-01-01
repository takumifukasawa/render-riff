/**
 * The external API (rr-mcp) of the browser version: the app's own (main/api/setup.ts), except which
 * instance the bridge picks by itself. For one worktree it takes the newest; opening a browser tab
 * must not turn an agent away from the running app (its edits would go to the throwaway copy), so
 * this instance counts as older than any app. `--instance <pid>` still names it.
 */
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setupExternalApi, type ExternalApi, type ExternalApiDeps } from '../main/api/setup';
import { createProjectTypes, refreshProjectTypes } from '../main/script-types';
import { app } from './electron-node';

/** Start time in seconds: below every app's milliseconds, and still in order among browser versions. */
async function yieldToApps(file: string): Promise<void> {
  const inst = JSON.parse(await readFile(file, 'utf8')) as { startedAt: number };
  inst.startedAt = Math.floor(inst.startedAt / 1000);
  const temp = `${file}.web.tmp`;
  await writeFile(temp, JSON.stringify(inst, null, 2), { mode: 0o600 }); // it holds the token
  await rename(temp, file);
}

export function setupWebExternalApi(
  deps: Omit<ExternalApiDeps, 'writeTypes'> & { defaultActive: () => readonly string[] },
): ExternalApi {
  const types = createProjectTypes({
    root: deps.projectRoot,
    sourceDir: () => join(app.getAppPath(), 'resources', 'script-types'),
    defaultActive: deps.defaultActive,
    log: deps.log,
  });
  const api = setupExternalApi({ ...deps, writeTypes: () => refreshProjectTypes(types) });
  void api.discoveryFile
    .then((file) => (file ? yieldToApps(file) : undefined))
    .catch((e: unknown) => deps.log(`[api] discovery file: ${String(e)}`));
  return api;
}
