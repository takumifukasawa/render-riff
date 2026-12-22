/**
 * F6-7: the player's shim files from the app's real module registry (the one the script loader
 * uses, `engine-service/scripts.ts`) and the web player profile. The build runs this in Node
 * (`vite.config.ts`, `runnerImport`) and writes each file into the build output, so a new module
 * or export cannot be forgotten in a hand-kept list.
 */
import { WEBGPU_PLAYER_PROFILE } from '@render-riff/features';
import { moduleRegistry, type ModuleRegistry } from '@render-riff/scene';
import '../../desktop/src/renderer/src/scene/app-registry';
import { scriptApiOf } from '../../desktop/src/renderer/src/scripts/script-api';
import { playerShimFiles, type ShimFile } from './script-shims';

/** Export names per module a script may import (`project` excluded, as in the app). */
export function scriptModuleExports(r: ModuleRegistry): Record<string, string[]> {
  return Object.fromEntries(
    Object.entries(scriptApiOf(r)).map(([name, api]) => [name, Object.keys(api).sort()]),
  );
}

export function builtShimFiles(): ShimFile[] {
  return playerShimFiles(
    scriptModuleExports(moduleRegistry),
    WEBGPU_PLAYER_PROFILE.unavailableModules,
  );
}
