import { resolve } from 'node:path';
import type { Plugin } from 'vite';
import { buildUsageMap } from '../../scripts/usage-map.mjs';

/**
 * UI07: `virtual:usage-map` = the design reference page's usage map (scripts/usage-map.mjs),
 * computed from the renderer sources when the module is loaded (a build, or a dev page load after
 * a source change). Only the dev page (design-ref/UsageMap.tsx) imports it.
 */
export function usageMap(): Plugin {
  const id = '\0virtual:usage-map';
  return {
    name: 'usage-map',
    resolveId: (source) => (source === 'virtual:usage-map' ? id : null),
    load: (loaded) =>
      loaded === id ? `export default ${JSON.stringify(buildUsageMap(resolve('../..')))};` : null,
    handleHotUpdate({ server }) {
      const mod = server.moduleGraph.getModuleById(id);
      if (mod) server.moduleGraph.invalidateModule(mod);
    },
  };
}
