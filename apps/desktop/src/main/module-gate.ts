/**
 * Decision 0042 §5: main's view of which modules are off, from the open project's
 * `settings.modules` (project.json). The same parse and dependency rule as the output window's
 * script registry (`packages/scene` module-config + `moduleState`), so the editor's panels, the
 * header and main's services (the iPhone link) agree with what the scripts see.
 *
 * Updated at start, on a project switch and whenever the scripts read the config (each script
 * load); listeners run only when the set of inactive modules changes. Plain data + functions.
 */
import {
  applyModuleConfig,
  createBuiltinModuleRegistry,
  isModuleActive,
  moduleListOf,
  parseModuleConfig,
  type ModuleInfo,
} from '@render-riff/scene';

/** The registered modules that are not active (disabled, or a dependency disabled), sorted. */
export function inactiveModulesOf(raw: unknown): string[] {
  const r = createBuiltinModuleRegistry();
  applyModuleConfig(r, parseModuleConfig(raw));
  return [...r.modules.keys()].filter((name) => !isModuleActive(r, name)).sort();
}

/** F5-6: every registered module with its state under the raw `settings.modules`. */
export function moduleListOfConfig(raw: unknown): ModuleInfo[] {
  const r = createBuiltinModuleRegistry();
  applyModuleConfig(r, parseModuleConfig(raw));
  return moduleListOf(r);
}

export type ModuleGate = {
  inactive: string[];
  known: boolean;
  listeners: Set<(inactive: readonly string[]) => void>;
};

export function createModuleGate(): ModuleGate {
  return { inactive: [], known: false, listeners: new Set() };
}

/** Whether `name` is active now (everything is, until the first read). */
export const moduleGateActive = (g: ModuleGate, name: string): boolean =>
  !g.inactive.includes(name);

/**
 * Put the raw `settings.modules` (undefined: absent / unreadable, every plugin on). The first call
 * always notifies (so services wait for it); later ones only on a change.
 */
export function setModuleGateConfig(g: ModuleGate, raw: unknown): void {
  const next = inactiveModulesOf(raw);
  const same =
    g.known && next.length === g.inactive.length && next.every((n, i) => n === g.inactive[i]);
  g.inactive = next;
  g.known = true;
  if (same) return;
  for (const cb of [...g.listeners]) cb(next);
}

export function onModuleGateChange(
  g: ModuleGate,
  cb: (inactive: readonly string[]) => void,
): () => void {
  g.listeners.add(cb);
  return () => void g.listeners.delete(cb);
}
