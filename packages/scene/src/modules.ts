/**
 * SA02 (decision 0022 D): modules and the module registry. A module bundles component
 * definitions, systems (once per frame / step, at an entity stage, before or after it) and exports
 * (functions scripts import, e.g. `burst(vfx, n)`). Names are import paths: `render-riff` and
 * `render-riff/<name>` ship with the app (reserved: `builtin`), outside plugins use their own
 * (`@someone/foo`), the project's `scripts/` is `project`.
 *
 * The registry records each module's enabled state and dependencies. A dependency must be
 * registered (earlier, or in the same `registerModules` batch); cycles are refused; a module
 * whose dependency is off is off too (`moduleState`). Always-on modules (`render-riff`,
 * `render-riff/vfx`) cannot be disabled and depend only on always-on modules. Plain data +
 * functions; the runner (SA03) reads `activeComponentDefinitions` / `moduleSystems`.
 */
import { Follow, Orbit } from './core-components';
import {
  IPHONE_MODULE,
  REMOTE_MODULE,
  iphoneInput,
  iphoneModuleParts,
  type IphoneExports,
  type IphoneInput,
} from './iphone-module';
import {
  latchMidiFeed,
  MIDI_MODULE,
  midiFeed,
  midiScriptApi,
  type MidiFeed,
  type MidiScriptApi,
} from './midi';
import { fromQuat, toQuat } from './rotation';
import {
  VFX_MODULE,
  vfxOutput,
  vfxScriptApi,
  type VfxOutput,
  type VfxScriptApi,
} from './vfx-module';
import type { AnyComponentDefinition, ScriptContext } from './script';

/** The entity stages a system can attach to (decision 0022 B frame order). */
export const SYSTEM_STAGES = ['fixedUpdate', 'update', 'lateUpdate'] as const;
export type SystemStage = (typeof SYSTEM_STAGES)[number];
export type SystemOrder = 'before' | 'after';

export type SystemDef = {
  stage: SystemStage;
  order: SystemOrder;
  run: (ctx: ScriptContext) => void;
};

type ModuleExports = { readonly [name: string]: unknown };
type NoExports = Record<never, never>;

export type ModuleSpec<E extends ModuleExports> = {
  name: string;
  dependencies?: readonly string[];
  components?: readonly AnyComponentDefinition[];
  systems?: readonly SystemDef[];
  exports?: E;
};

export type ModuleDefinition<E extends ModuleExports = ModuleExports> = {
  readonly kind: 'module';
  readonly name: string;
  readonly dependencies: readonly string[];
  readonly components: readonly AnyComponentDefinition[];
  readonly systems: readonly SystemDef[];
  readonly exports: E;
};

/** `render-riff`, `render-riff/vfx`, `project`, `@someone/foo`, `@someone/foo/bar`. */
const MODULE_NAME_RE = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)*$/;

export function defineModule<E extends ModuleExports = NoExports>(
  spec: ModuleSpec<E>,
): ModuleDefinition<E> {
  const name = spec.name;
  if (!MODULE_NAME_RE.test(name))
    throw new Error(`defineModule: bad name "${name}" (an import path, e.g. @someone/foo)`);
  const dependencies = [...(spec.dependencies ?? [])];
  const dup = firstDuplicate(dependencies);
  if (dup !== undefined) throw new Error(`defineModule ${name}: dependency ${dup} listed twice`);
  const components = [...(spec.components ?? [])];
  const dupC = firstDuplicate(components.map((c) => c.id));
  if (dupC !== undefined) throw new Error(`defineModule ${name}: component ${dupC} listed twice`);
  const systems = (spec.systems ?? []).map((s) => {
    if (!(SYSTEM_STAGES as readonly string[]).includes(s.stage))
      throw new Error(
        `defineModule ${name}: system stage must be one of ${SYSTEM_STAGES.join(', ')}`,
      );
    if (s.order !== 'before' && s.order !== 'after')
      throw new Error(`defineModule ${name}: system order must be before or after`);
    if (typeof s.run !== 'function')
      throw new Error(`defineModule ${name}: system run must be a function`);
    return { ...s };
  });
  return Object.freeze({
    kind: 'module' as const,
    name,
    dependencies,
    components,
    systems,
    exports: spec.exports ?? ({} as E),
  });
}

function firstDuplicate(xs: readonly string[]): string | undefined {
  return xs.find((x, i) => xs.indexOf(x) !== i);
}

// --- registry ----------------------------------------------------------------------------------

export type ModuleEntry = {
  readonly module: ModuleDefinition;
  enabled: boolean;
  readonly alwaysOn: boolean;
};

/** Insertion order is a dependency order (a module comes after its dependencies). */
export type ModuleRegistry = { readonly modules: Map<string, ModuleEntry> };

export type RegisterModuleOptions = {
  /** Ships with the app: may use the reserved `render-riff` names. */
  builtin?: boolean;
  /** Cannot be disabled; may depend only on always-on modules. */
  alwaysOn?: boolean;
  /** Initial state (default true). */
  enabled?: boolean;
};

export function createModuleRegistry(): ModuleRegistry {
  return { modules: new Map() };
}

const isReservedName = (name: string): boolean =>
  name === 'render-riff' || name.startsWith('render-riff/');

/** SB05b: a module that ships with the app (only those may use a reserved name). */
export const isBuiltinModuleName = isReservedName;

/**
 * Registers a batch (any order; dependencies may be inside the batch or already registered).
 * All or nothing: throws on a duplicate name, a reserved name without `builtin`, an unknown
 * dependency, a cycle, an always-on module depending on one that is not, or a component type id
 * another module already defines.
 */
export function registerModules(
  r: ModuleRegistry,
  mods: readonly ModuleDefinition[],
  o: RegisterModuleOptions = {},
): void {
  const alwaysOn = o.alwaysOn ?? false;
  const enabled = o.enabled ?? true;
  if (alwaysOn && !enabled)
    throw new Error('registerModules: an always on module cannot start disabled');
  const batch = new Map<string, ModuleDefinition>();
  for (const m of mods) {
    if (r.modules.has(m.name) || batch.has(m.name))
      throw new Error(`registerModules: module ${m.name} is already registered`);
    if (isReservedName(m.name) && !o.builtin)
      throw new Error(`registerModules: ${m.name} is reserved for modules that ship with the app`);
    batch.set(m.name, m);
  }
  for (const m of mods) {
    for (const d of m.dependencies) {
      if (!r.modules.has(d) && !batch.has(d))
        throw new Error(`registerModules: ${m.name} has an unknown dependency ${d}`);
      if (alwaysOn && !batch.has(d) && !r.modules.get(d)!.alwaysOn)
        throw new Error(
          `registerModules: always on ${m.name} depends on ${d}, which can be disabled`,
        );
    }
  }
  const owners = new Map<string, string>();
  for (const e of r.modules.values())
    for (const c of e.module.components) owners.set(c.id, e.module.name);
  for (const m of mods) {
    for (const c of m.components) {
      const owner = owners.get(c.id);
      if (owner !== undefined)
        throw new Error(
          `registerModules: component ${c.id} of ${m.name} is already defined by ${owner}`,
        );
      owners.set(c.id, m.name);
    }
  }
  for (const m of topoOrder(batch)) r.modules.set(m.name, { module: m, enabled, alwaysOn });
}

export function registerModule(
  r: ModuleRegistry,
  mod: ModuleDefinition,
  o: RegisterModuleOptions = {},
): void {
  registerModules(r, [mod], o);
}

/** Batch modules after their in-batch dependencies; throws `cycle: a -> b -> a`. */
function topoOrder(batch: Map<string, ModuleDefinition>): ModuleDefinition[] {
  const out: ModuleDefinition[] = [];
  const done = new Set<string>();
  const path: string[] = [];
  const visit = (m: ModuleDefinition): void => {
    if (done.has(m.name)) return;
    const at = path.indexOf(m.name);
    if (at >= 0)
      throw new Error(`registerModules: cycle: ${[...path.slice(at), m.name].join(' -> ')}`);
    path.push(m.name);
    for (const d of m.dependencies) {
      const dm = batch.get(d);
      if (dm) visit(dm);
    }
    path.pop();
    done.add(m.name);
    out.push(m);
  };
  for (const m of batch.values()) visit(m);
  return out;
}

/**
 * SB02: removes module `name` (the project's `project` module is replaced on every script
 * generation). Throws when it is unknown, always on, or another registered module depends on it.
 */
export function unregisterModule(r: ModuleRegistry, name: string): void {
  const e = entryOf(r, name);
  if (e.alwaysOn) throw new Error(`modules: ${name} is always on`);
  for (const [n, other] of r.modules)
    if (other.module.dependencies.includes(name))
      throw new Error(`modules: ${n} depends on ${name}`);
  r.modules.delete(name);
}

function entryOf(r: ModuleRegistry, name: string): ModuleEntry {
  const e = r.modules.get(name);
  if (!e) throw new Error(`modules: unknown module ${name}`);
  return e;
}

export function setModuleEnabled(r: ModuleRegistry, name: string, enabled: boolean): void {
  const e = entryOf(r, name);
  if (!enabled && e.alwaysOn) throw new Error(`modules: ${name} is always on`);
  e.enabled = enabled;
}

/**
 * `dependency-disabled`: enabled itself, but `dependency` (a direct one) is off; `cause` = the
 * disabled module at the root of it (what to switch on).
 */
export type ModuleState =
  | { state: 'enabled' }
  | { state: 'disabled' }
  | { state: 'dependency-disabled'; dependency: string; cause: string };

export function moduleState(r: ModuleRegistry, name: string): ModuleState {
  const e = entryOf(r, name);
  if (!e.enabled) return { state: 'disabled' };
  for (const d of e.module.dependencies) {
    const s = moduleState(r, d);
    if (s.state === 'disabled') return { state: 'dependency-disabled', dependency: d, cause: d };
    if (s.state === 'dependency-disabled')
      return { state: 'dependency-disabled', dependency: d, cause: s.cause };
  }
  return { state: 'enabled' };
}

export function isModuleActive(r: ModuleRegistry, name: string): boolean {
  return moduleState(r, name).state === 'enabled';
}

/** Active modules, dependencies first. */
export function activeModules(r: ModuleRegistry): ModuleDefinition[] {
  const out: ModuleDefinition[] = [];
  for (const [name, e] of r.modules) if (isModuleActive(r, name)) out.push(e.module);
  return out;
}

/** Modules that depend on `name`, directly or not (registry order): shown next to a toggle. */
export function moduleDependents(r: ModuleRegistry, name: string): string[] {
  entryOf(r, name);
  const hit = new Set([name]);
  const out: string[] = [];
  for (const [n, e] of r.modules) {
    if (e.module.dependencies.some((d) => hit.has(d))) {
      hit.add(n);
      out.push(n);
    }
  }
  return out;
}

/** The component definitions of the active modules, in module order. */
export function activeComponentDefinitions(r: ModuleRegistry): AnyComponentDefinition[] {
  return activeModules(r).flatMap((m) => m.components);
}

/** The systems of the active modules at one stage / order, in module order. */
export function moduleSystems(
  r: ModuleRegistry,
  stage: SystemStage,
  order: SystemOrder,
): SystemDef[] {
  return activeModules(r).flatMap((m) =>
    m.systems.filter((s) => s.stage === stage && s.order === order),
  );
}

// --- built-in modules --------------------------------------------------------------------------

/** Entities, components, params, time, random. */
export const CORE_MODULE = 'render-riff';

/**
 * SA06: Orbit and Follow are the core module's components (run by the runner) and exports.
 * V605: the rotation helpers `fromQuat` / `toQuat` too (`transform.r` is Euler degrees).
 */
export const coreModule = defineModule({
  name: CORE_MODULE,
  components: [Orbit, Follow],
  exports: { Orbit, Follow, fromQuat, toQuat },
});

/** SC04b: the always-on `render-riff/vfx` over `out`: its exports (`burst`; vfx-module.ts). */
export function createVfxModule(out: VfxOutput): ModuleDefinition<VfxScriptApi> {
  return defineModule({
    name: VFX_MODULE,
    dependencies: [CORE_MODULE],
    exports: vfxScriptApi(out),
  });
}
/** The built-in `render-riff/vfx` (writes into the app-wide `vfxOutput`). */
export const vfxModule = createVfxModule(vfxOutput);

/** SC01: the iPhone plugin module reading `input` (iphone-module.ts). */
export function createIphoneModule(input: IphoneInput): ModuleDefinition<IphoneExports> {
  return defineModule({
    name: IPHONE_MODULE,
    dependencies: [CORE_MODULE],
    ...iphoneModuleParts(input),
  });
}
/** The built-in `render-riff/iphone` (reads the app-wide `iphoneInput`). */
export const iphoneModule = createIphoneModule(iphoneInput);

/**
 * SC02: the `render-riff/midi` plugin over `feed`: its exports (`cc`, `ccRaw`, `notes`) and the
 * system that latches the feed at the start of each frame (`update` / `before`; midi.ts).
 */
export function createMidiModule(feed: MidiFeed): ModuleDefinition<MidiScriptApi> {
  return defineModule({
    name: MIDI_MODULE,
    dependencies: [CORE_MODULE],
    systems: [{ stage: 'update', order: 'before', run: () => latchMidiFeed(feed) }],
    exports: midiScriptApi(feed),
  });
}
export const midiModule = createMidiModule(midiFeed);

/** F5-7: `render-riff/remote` (iphone-module.ts `REMOTE_MODULE`): a gate only, no exports. */
export const remoteModule: ModuleDefinition = defineModule({
  name: REMOTE_MODULE,
  dependencies: [CORE_MODULE, IPHONE_MODULE],
});

/** The modules that ship with the app: the always-on ones, then the plugins (can be disabled). */
export function registerBuiltinModules(r: ModuleRegistry): void {
  registerModules(r, [coreModule, vfxModule], { builtin: true, alwaysOn: true });
  registerModules(r, [iphoneModule, midiModule, remoteModule], { builtin: true });
}

export function createBuiltinModuleRegistry(): ModuleRegistry {
  const r = createModuleRegistry();
  registerBuiltinModules(r);
  return r;
}

/** The app-wide module registry (like `sceneRegistry`); plugins register into it. */
export const moduleRegistry: ModuleRegistry = createBuiltinModuleRegistry();
