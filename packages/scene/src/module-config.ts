/**
 * SC04 (decision 0022 D): which modules are on, from the project (`project.json`
 * `settings.modules`, written by the Inspector's Modules switches (F5-6) / `modules.set`, or by
 * hand), and the module list the editor shows.
 *
 *   "settings": { "modules": { "render-riff/midi": { "enabled": false } } }
 *
 * A plugin not listed is on (deleting the entry switches it back on). Always-on modules cannot be
 * disabled: the entry is ignored with a note. A disabled module's dependents are off too
 * (`moduleState`). Plain data + functions; no fs (main reads the file, the output window applies
 * it before each script load).
 */
import { moduleState, type ModuleRegistry } from './modules';

export type ModuleConfig = {
  /** Module name -> enabled, for the entries that were well-formed. */
  enabled: Record<string, boolean>;
  /** Problems found reading the entries (shown as diagnostics). */
  notes: string[];
};

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const PREFIX = 'project.json modules: ';

/** Reads `settings.modules` (any JSON): the entries `{ name: { enabled: boolean } }`. */
export function parseModuleConfig(raw: unknown): ModuleConfig {
  const out: ModuleConfig = { enabled: {}, notes: [] };
  if (raw === undefined || raw === null) return out;
  if (!isObject(raw)) {
    out.notes.push(`${PREFIX}must be an object of { "<module>": { "enabled": true | false } }`);
    return out;
  }
  for (const [name, v] of Object.entries(raw)) {
    if (!isObject(v) || typeof v['enabled'] !== 'boolean')
      out.notes.push(`${PREFIX}${name}: "enabled" must be a boolean`);
    else out.enabled[name] = v['enabled'];
  }
  return out;
}

/**
 * Puts the config on the registry: every plugin gets the configured state (on when not listed).
 * Returns the notes (the parse's, entries naming an always-on or unknown module).
 */
export function applyModuleConfig(r: ModuleRegistry, c: ModuleConfig): string[] {
  const notes = [...c.notes];
  for (const [name, on] of Object.entries(c.enabled)) {
    const e = r.modules.get(name);
    if (!e || name === 'project') notes.push(`${PREFIX}unknown module ${name} (ignored)`);
    else if (e.alwaysOn && !on)
      notes.push(`${PREFIX}${name} is always on and cannot be disabled (ignored)`);
  }
  for (const [name, e] of r.modules) {
    if (e.alwaysOn || name === 'project') continue;
    e.enabled = c.enabled[name] ?? true;
  }
  return notes;
}

/**
 * F5-6: `settings.modules` after switching `name` on or off. Off writes `{ enabled: false }`; on
 * removes the entry (a plugin not listed is on), and an object left empty is `undefined` (drop the
 * key). The other entries are kept as written; an absent or malformed value starts afresh.
 */
export function withModuleEnabled(
  raw: unknown,
  name: string,
  enabled: boolean,
): Record<string, unknown> | undefined {
  const next: Record<string, unknown> = isObject(raw) ? { ...raw } : {};
  if (enabled) delete next[name];
  else next[name] = { enabled: false };
  return Object.keys(next).length > 0 ? next : undefined;
}

/** F5-6: why `name` cannot be switched on or off (null: it is a plugin of the registry). */
export function moduleSetProblem(r: ModuleRegistry, name: string): string | null {
  if (name === 'project') return 'the project module (your scripts) cannot be switched off';
  const e = r.modules.get(name);
  if (!e) return `unknown module ${name}`;
  if (e.alwaysOn) return `${name} is always on`;
  return null;
}

export type ModuleInfo = {
  name: string;
  /** `built-in`: ships with the app, always on; `plugin`: ships with the app, can be disabled. */
  kind: 'built-in' | 'plugin' | 'project';
  alwaysOn: boolean;
  state: 'enabled' | 'disabled' | 'dependency-disabled';
  /** Why it is not enabled (null when enabled). */
  reason: string | null;
  dependencies: string[];
  /** The component type ids it defines (the editor shows these inactive while it is off). */
  components: string[];
};

/** Every registered module, dependencies first (registry order). */
export function moduleListOf(r: ModuleRegistry): ModuleInfo[] {
  const out: ModuleInfo[] = [];
  for (const [name, e] of r.modules) {
    const s = moduleState(r, name);
    out.push({
      name,
      kind: name === 'project' ? 'project' : e.alwaysOn ? 'built-in' : 'plugin',
      alwaysOn: e.alwaysOn,
      state: s.state,
      reason:
        s.state === 'disabled'
          ? 'disabled in project.json'
          : s.state === 'dependency-disabled'
            ? `dependency ${s.cause} is disabled`
            : null,
      dependencies: [...e.module.dependencies],
      components: e.module.components.map((c) => c.id),
    });
  }
  return out;
}
