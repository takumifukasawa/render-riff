/**
 * OUTPUT window (SB02, decision 0022 E): loads the project's `scripts/**` as one generation and
 * puts their component definitions into the module registry as the `project` module.
 *
 * One load: install the API objects (script-api.ts) -> `scripts.begin` (main lists, strips and
 * rewrites every file: a new generation, its edit tables and what it found) -> `import()` every
 * file at `rr-script://g<gen>/scripts/...` -> every exported component definition. A new
 * generation re-evaluates the whole graph (the host differs); the API shims stay one module.
 *
 * Problems become `ScriptDiagnostic`s with file / line / col: main's (strip / syntax / imports;
 * the file answers with a module that throws them, `rrScript`), a top-level throw (its stack
 * mapped back to source columns), a load that never reached main (CSP / fetch), a component id
 * defined twice or taken by another module. A file that failed adds no components; the others
 * load.
 *
 * RB02: nothing waits for ever. `scripts.begin` and each file's `import()` get
 * `SCRIPT_LOAD_TIMEOUT_MS`: a file whose top-level code never finishes (a top-level await that
 * never settles) is a diagnostic for that file (its pending import is abandoned, the others load);
 * a begin main never answers rejects the load. The trust prompt is not a hang: while main says it
 * is asking (`trustAsking`), the begin timeout starts again.
 *
 * Plain data + functions.
 */
import {
  defineModule,
  isComponentDefinition,
  registerModule,
  unregisterModule,
  type AnyComponentDefinition,
  type ModuleRegistry,
} from '@render-riff/scene';
import type { ScriptsApi } from '../../../shared/preload-api';
import {
  mapScriptStack,
  scriptDiagnosticOf,
  scriptFrames,
  scriptUrl,
  type ScriptDiagnostic,
  type ScriptEdits,
  type ScriptPlace,
} from '../../../shared/scripts';
import type { ScriptLoadPurpose } from '../../../shared/script-safety';
import { installScriptApi, PROJECT_MODULE, scriptApiOf, scriptModulesInfo } from './script-api';

/** RB02: how long `scripts.begin` (apart from the trust prompt) and each file's import may take. */
export const SCRIPT_LOAD_TIMEOUT_MS = 15_000;

/** Edit tables kept for mapping stacks (the running generation and a few before it). */
export const KEPT_EDIT_TABLES = 4;

export type LoadedComponent = {
  def: AnyComponentDefinition;
  /** Project-relative script (`scripts/spin.ts`). */
  file: string;
  exportName: string;
};

export type ScriptLoad = {
  gen: number;
  files: string[];
  components: LoadedComponent[];
  diagnostics: ScriptDiagnostic[];
  /** SB04: info lines for the Console (from main, each sent once). */
  notes: string[];
};

export type ScriptLoaderDeps = {
  api: Pick<ScriptsApi, 'begin' | 'trustAsking'>;
  registry: ModuleRegistry;
  /** Default: `import()`. */
  importUrl?: (url: string) => Promise<Record<string, unknown>>;
  /** F6-4: the URL of a project script of generation `gen`; default the app's `rr-script:` scheme. */
  scriptUrl?: (gen: number, path: string) => string;
  /** Default: `globalThis` (where the API objects go). */
  global?: object;
  /** RB02: default `SCRIPT_LOAD_TIMEOUT_MS`. */
  loadTimeoutMs?: number;
};

export type ScriptLoader = {
  readonly deps: ScriptLoaderDeps;
  /** Edit tables by generation (the last `KEPT_EDIT_TABLES`). */
  readonly edits: Map<number, ScriptEdits>;
};

export function createScriptLoader(deps: ScriptLoaderDeps): ScriptLoader {
  return { deps, edits: new Map() };
}

const defaultImport = (url: string): Promise<Record<string, unknown>> =>
  import(/* @vite-ignore */ url) as Promise<Record<string, unknown>>;

const sameDiagnostic = (a: ScriptDiagnostic, b: ScriptDiagnostic): boolean =>
  a.file === b.file && a.line === b.line && a.col === b.col && a.message === b.message;

function pushOnce(list: ScriptDiagnostic[], d: ScriptDiagnostic): void {
  if (!list.some((x) => sameDiagnostic(x, d))) list.push(d);
}

const TIMED_OUT = Symbol('timed out');

/**
 * RB02: `p`, or `TIMED_OUT` after `ms`. When the time is up `extend` is asked (answered within
 * `ms` too); true starts the time again (the trust prompt is open).
 */
function settleWithin<T>(
  p: Promise<T>,
  ms: number,
  extend?: () => Promise<boolean>,
): Promise<T | typeof TIMED_OUT> {
  return new Promise((resolve, reject) => {
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (f: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      f();
    };
    const arm = () => {
      timer = setTimeout(() => {
        if (done) return;
        if (!extend) return finish(() => resolve(TIMED_OUT));
        const answer = Promise.race([
          extend().catch(() => false),
          new Promise<boolean>((r) => setTimeout(() => r(false), ms)),
        ]);
        void answer.then((more) => {
          if (done) return;
          if (more) arm();
          else finish(() => resolve(TIMED_OUT));
        });
      }, ms);
    };
    arm();
    p.then(
      (v) => finish(() => resolve(v)),
      (e: unknown) => finish(() => reject(e)),
    );
  });
}

/** The problem an `import()` of `file` rejected with, as a diagnostic. */
export function importDiagnostic(l: ScriptLoader, file: string, e: unknown): ScriptDiagnostic {
  const fromMain = scriptDiagnosticOf(e);
  if (fromMain) return fromMain;
  const err = e as { name?: string; message?: string; stack?: string } | null;
  const message = err?.message ?? String(e);
  const frame = scriptFrames(err?.stack ?? '', (g) => l.edits.get(g) ?? null)[0];
  if (frame)
    return { ...frame, message: `${err?.name ?? 'Error'} at load (top-level code): ${message}` };
  if (/Failed to fetch dynamically imported module/.test(message))
    return {
      file,
      line: null,
      col: null,
      message: `could not load ${file}: ${message} (the rr-script: request never reached main: Content-Security-Policy or a missing file; see the output window's console)`,
    };
  return { file, line: null, col: null, message: `could not load ${file}: ${message}` };
}

/**
 * Loads a new generation (nothing is registered yet: `applyScriptLoad`). SB05: `purpose` goes to
 * main's gate (a stopped project runs again on `play` only).
 */
export async function loadScripts(
  l: ScriptLoader,
  purpose: ScriptLoadPurpose = 'schema',
): Promise<ScriptLoad> {
  const { registry } = l.deps;
  const api = scriptApiOf(registry);
  installScriptApi(api, l.deps.global);
  const ms = l.deps.loadTimeoutMs ?? SCRIPT_LOAD_TIMEOUT_MS;
  const trustAsking = l.deps.api.trustAsking?.bind(l.deps.api);
  const begin = await settleWithin(
    l.deps.api.begin(scriptModulesInfo(registry, api), purpose),
    ms,
    trustAsking,
  );
  if (begin === TIMED_OUT)
    throw new Error(`main did not answer scripts:begin within ${ms / 1000} s`);
  l.edits.set(begin.gen, begin.edits);
  for (const g of [...l.edits.keys()].sort((a, b) => a - b).slice(0, -KEPT_EDIT_TABLES))
    l.edits.delete(g);
  const diagnostics: ScriptDiagnostic[] = [];
  for (const d of begin.diagnostics) pushOnce(diagnostics, d);
  const importUrl = l.deps.importUrl ?? defaultImport;
  const urlOf = l.deps.scriptUrl ?? scriptUrl;
  const found: LoadedComponent[] = [];
  // one at a time, in path order: a file's top-level code runs in a stable order
  for (const file of begin.files) {
    let mod: Record<string, unknown> | typeof TIMED_OUT;
    try {
      mod = await settleWithin(importUrl(urlOf(begin.gen, file)), ms);
    } catch (e) {
      pushOnce(diagnostics, importDiagnostic(l, file, e));
      continue;
    }
    if (mod === TIMED_OUT) {
      pushOnce(diagnostics, {
        file,
        line: null,
        col: null,
        message: `${file}: its top-level code did not finish within ${ms / 1000} s (a top-level await that never settles?): skipped`,
      });
      continue;
    }
    for (const [exportName, v] of Object.entries(mod))
      if (isComponentDefinition(v)) found.push({ def: v, file, exportName });
  }
  // other modules' component ids (the project's may not take them)
  const owners = new Map<string, string>();
  for (const [name, e] of registry.modules)
    if (name !== PROJECT_MODULE) for (const c of e.module.components) owners.set(c.id, name);
  const components: LoadedComponent[] = [];
  for (const c of found) {
    const prev = components.find((x) => x.def.id === c.def.id);
    if (prev?.def === c.def) continue; // the same definition re-exported
    const owner = owners.get(c.def.id);
    if (prev || owner)
      pushOnce(diagnostics, {
        file: c.file,
        line: null,
        col: null,
        message: owner
          ? `component id ${c.def.id} (${c.exportName}) is already defined by ${owner}: ignored`
          : `component id ${c.def.id} (${c.exportName}) is already defined in ${prev!.file} (${prev!.exportName}): ignored`,
      });
    else components.push(c);
  }
  return { gen: begin.gen, files: begin.files, components, diagnostics, notes: begin.notes ?? [] };
}

/** The `project` module of the registry becomes `load`'s components. */
export function applyScriptLoad(r: ModuleRegistry, load: ScriptLoad): void {
  if (r.modules.has(PROJECT_MODULE)) unregisterModule(r, PROJECT_MODULE);
  registerModule(
    r,
    defineModule({ name: PROJECT_MODULE, components: load.components.map((c) => c.def) }),
  );
}

/**
 * Where a runtime exception of a script happened: the first project-script frame of its stack
 * (source columns), and the stack with those frames written as `scripts/a.ts:L:C`. Null when the
 * stack has no project-script frame (an app component threw).
 */
export function locateScriptError(
  l: ScriptLoader,
  e: unknown,
): (ScriptPlace & { stack: string }) | null {
  const stack = (e as { stack?: unknown } | null)?.stack;
  if (typeof stack !== 'string') return null;
  const editsOf = (g: number) => l.edits.get(g) ?? null;
  const frame = scriptFrames(stack, editsOf)[0];
  return frame ? { ...frame, stack: mapScriptStack(stack, editsOf) } : null;
}
