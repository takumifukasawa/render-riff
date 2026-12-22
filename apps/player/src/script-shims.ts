/**
 * F6-7: the shim modules an exported script imports instead of the app's modules. F6-5 rewrites
 * `import { cc } from 'render-riff/midi'` in `scripts/a.ts` to `../rr/api/render-riff/midi.js`
 * (`exportShimPath`, relative to the importing file; the module name's `/` stays a folder), so the
 * player build writes one file per script module at `rr/api/<module>.js` of the folder root.
 *
 * A shim re-exports the player's API object for that module (`globalThis.__rrScriptApi[<module>]`,
 * installed by the script loader as in the app's output window). A module the target profile has
 * no implementation for (`TargetProfile.unavailableModules`: iPhone, MIDI) gets a stub with the
 * same export names: it reports "unavailable in the web player" once on the console and still
 * re-exports the installed object, whose values stay at their defaults (no input), so a script
 * that imports it keeps running (F6-1 `runs-without-input`).
 *
 * Pure: the build (`vite.config.ts`, through `shim-files.ts`) and the tests call it.
 */
import type { ModuleUnavailable } from '@render-riff/features';
import { SCRIPT_API_GLOBAL } from '../../desktop/src/shared/scripts';

/** The folder of the shims, relative to the exported folder's root (F6-5 `exportShimPath`). */
export const SHIM_DIR = 'rr/api';

/** What the stub of an unavailable module says (once, when a script first imports it). */
export const UNAVAILABLE_TEXT = 'unavailable in the web player';

export type ShimFile = { path: string; text: string };

const MODULE_NAME = /^[A-Za-z0-9_@][\w.@-]*(\/[A-Za-z0-9_][\w.-]*)*$/;
const EXPORT_NAME = /^[A-Za-z_$][\w$]*$/;

/** `rr/api/<module>.js`; a name that could leave the folder is refused. */
export function shimPath(name: string): string {
  if (!MODULE_NAME.test(name) || name.split('/').includes('..'))
    throw new Error(`script module name ${JSON.stringify(name)} cannot be a shim path`);
  return `${SHIM_DIR}/${name}.js`;
}

/** One shim (or stub, with `unavailable`) module's text. */
export function shimText(
  name: string,
  exports: readonly string[],
  unavailable?: ModuleUnavailable,
): string {
  const names = [...new Set(exports)].filter((n) => EXPORT_NAME.test(n)).sort();
  const key = JSON.stringify(name);
  const lines = unavailable
    ? [
        `console.warn(${JSON.stringify(`${name}: ${UNAVAILABLE_TEXT} (${unavailable.reason})`)});`,
        `const m = globalThis.${SCRIPT_API_GLOBAL}?.[${key}] ?? {};`,
      ]
    : [
        `const m = globalThis.${SCRIPT_API_GLOBAL}?.[${key}];`,
        `if (!m) throw new Error(${JSON.stringify(`${name}: the scripting API is not installed in this page`)});`,
      ];
  lines.push(names.length > 0 ? `export const { ${names.join(', ')} } = m;` : 'export {};', '');
  return lines.join('\n');
}

/**
 * Every shim file: `modules` = export names per script module (`scriptModuleExports`), the
 * unavailable ones from the target profile. Sorted by path.
 */
export function playerShimFiles(
  modules: Readonly<Record<string, readonly string[]>>,
  unavailable: Readonly<Record<string, ModuleUnavailable>> = {},
): ShimFile[] {
  return Object.keys(modules)
    .sort()
    .map((name) => ({
      path: shimPath(name),
      text: shimText(name, modules[name]!, unavailable[name]),
    }));
}
