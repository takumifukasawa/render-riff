/**
 * OUTPUT window (SB02, decision 0022 E): the API objects project scripts import. A script's
 * `import { defineComponent } from 'render-riff'` is rewritten by main to the shim
 * `rr-script://api/render-riff.js`, which re-exports `globalThis.__rrScriptApi['render-riff']`:
 * the very functions of this bundle (one realm, one copy of the API's state).
 *
 * The objects come from the module registry (every registered module's `exports`; `render-riff`
 * adds the definers), and the export names main writes into the shims come from these objects
 * (`scriptModulesInfo`), so a new export cannot be forgotten in a hand-kept list.
 *
 * Plain data + functions.
 */
import {
  CORE_MODULE,
  defineComponent,
  defineModule,
  Entity,
  isModuleActive,
  prop,
  type ModuleRegistry,
} from '@render-riff/scene';
import { SCRIPT_API_GLOBAL, type ScriptModulesInfo } from '../../../shared/scripts';

/** The project's own module (its `scripts/`): never importable by name. */
export const PROJECT_MODULE = 'project';

export type ScriptApi = Record<string, Readonly<Record<string, unknown>>>;

/** What `render-riff` gives a script besides the core module's exports. */
export const CORE_API = { defineComponent, defineModule, prop, Entity } as const;

/** One API object per registered module (but `project`), by module name. */
export function scriptApiOf(r: ModuleRegistry): ScriptApi {
  const api: ScriptApi = {};
  for (const [name, e] of r.modules) {
    if (name === PROJECT_MODULE) continue;
    api[name] = Object.freeze({
      ...e.module.exports,
      ...(name === CORE_MODULE ? CORE_API : {}),
    });
  }
  return api;
}

/** The modules a script may import now (active: their export names) and the inactive ones. */
export function scriptModulesInfo(r: ModuleRegistry, api: ScriptApi): ScriptModulesInfo {
  const active: Record<string, string[]> = {};
  const inactive: string[] = [];
  for (const name of Object.keys(api)) {
    if (isModuleActive(r, name)) active[name] = Object.keys(api[name]!).sort();
    else inactive.push(name);
  }
  return { active, inactive };
}

/** Puts the API objects on the output window's global (what the shims read). */
export function installScriptApi(api: ScriptApi, g: object = globalThis): void {
  (g as Record<string, unknown>)[SCRIPT_API_GLOBAL] = api;
}
