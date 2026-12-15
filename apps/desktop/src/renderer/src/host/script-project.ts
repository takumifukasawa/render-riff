/**
 * OUTPUT window (SB02, decision 0022 E): when the project's scripts are (re)loaded, and what the
 * editor is told (`scripts.state`).
 *
 * - Play / Restart load a new generation before the runner runs a frame (script-output.ts gates
 *   the runner on `reload()`): what runs is what is saved at that moment.
 * - No hot reload: a save during Play changes nothing; `changed` turns on ("changed: Restart to
 *   apply") until the next load.
 * - A save in Edit (and the first load at start, and Stop after a save during Play) re-imports for
 *   the props schema only: top-level code runs, no lifecycle runs (the runner is not playing).
 *
 * Loads run one after another; asking again while one is waiting gives that one. RB02: `loading`
 * stays on until the last queued load ends (the watchdog's `live` and the editor's repair, which
 * waits for `!loading`, see one run). A load that never settles times out (script-loader.ts).
 *
 * Plain data + functions.
 */
import type { ScriptsStateEvent } from './protocol';
import { strongerPurpose, type ScriptLoadPurpose } from '../../../shared/script-safety';
import {
  applyModuleConfig,
  moduleListOf,
  parseModuleConfig,
  propsMeta,
  type ModuleRegistry,
  type SceneRegistry,
} from '@render-riff/scene';
import { syncProjectComponents } from '../scripts/project-components';
import {
  applyScriptLoad,
  locateScriptError,
  loadScripts,
  type ScriptLoad,
  type ScriptLoader,
} from '../scripts/script-loader';

export type ScriptProjectDeps = {
  loader: ScriptLoader;
  registry: ModuleRegistry;
  /**
   * SB03: the scene registry the project's component types go into (owner `project`), so the
   * mirror's op applier takes edits of their props. Absent: not registered (tests).
   */
  sceneRegistry?: SceneRegistry;
  /**
   * SC04: the project's `settings.modules` as written (project.json, read fresh); applied to the
   * registry before each load. Absent: every plugin stays on.
   */
  moduleConfig?: () => Promise<unknown>;
  /** The output runs Play now. */
  playing: () => boolean;
  emit: (e: ScriptsStateEvent) => void;
  /** Default: console.error / console.info. */
  log?: (level: 'error' | 'info', line: string) => void;
};

export type ScriptProject = {
  readonly deps: ScriptProjectDeps;
  state: ScriptsStateEvent;
  /** The tail of the load queue. */
  queue: Promise<void>;
  /** A load queued but not started yet (a second ask joins it). */
  waiting: Promise<void> | null;
  /** A save arrived while a load ran (it may have missed it): still `changed` in Play. */
  savedDuringLoad: boolean;
  /** SB05: what the waiting load is for (the strongest ask that joined it). */
  waitingPurpose: ScriptLoadPurpose;
  /** SB05: files of the last load (0 = no project code can run: the watchdog has nothing to do). */
  files: number;
};

export function createScriptProject(deps: ScriptProjectDeps): ScriptProject {
  return {
    deps,
    state: { generation: 0, loading: false, changed: false, components: [], diagnostics: [] },
    queue: Promise.resolve(),
    waiting: null,
    savedDuringLoad: false,
    waitingPurpose: 'schema',
    files: 0,
  };
}

const defaultLog = (level: 'error' | 'info', line: string): void =>
  level === 'error' ? console.error(line) : console.info(line);

function emitState(p: ScriptProject, next: Partial<ScriptsStateEvent>): void {
  p.state = { ...p.state, ...next };
  p.deps.emit(p.state);
}

/** The `scripts.state` of a load. */
export function scriptsStateOf(load: ScriptLoad): ScriptsStateEvent {
  return {
    generation: load.gen,
    loading: false,
    changed: false,
    components: load.components.map((c) => ({
      id: c.def.id,
      file: c.file,
      exportName: c.exportName,
      props: propsMeta(c.def),
      // CA3 (0037 §5.2): the marker event names it handles (the editor offers them)
      events: Object.keys(c.def.events ?? {}),
    })),
    diagnostics: load.diagnostics,
    notes: load.notes,
  };
}

/** The project.json problem of the module config as a diagnostic (no line: the file is JSON). */
const moduleDiagnostic = (message: string): ScriptsStateEvent['diagnostics'][number] => ({
  file: 'project.json',
  line: null,
  col: null,
  message,
});

/** Reads `settings.modules` and applies it to the registry; the notes (ignored entries). */
async function applyProjectModules(p: ScriptProject): Promise<string[]> {
  if (!p.deps.moduleConfig) return [];
  let raw: unknown;
  let unreadable: string | null = null;
  try {
    raw = await p.deps.moduleConfig();
  } catch (e) {
    // unreadable project.json: every plugin on (main logged the reason); the diagnostic says why
    raw = undefined;
    unreadable = e instanceof Error ? e.message : String(e);
  }
  const notes = applyModuleConfig(p.deps.registry, parseModuleConfig(raw));
  return unreadable === null ? notes : [unreadable, ...notes];
}

async function runLoad(p: ScriptProject): Promise<void> {
  const purpose = p.waitingPurpose;
  p.waiting = null;
  p.waitingPurpose = 'schema';
  p.savedDuringLoad = false;
  const log = p.deps.log ?? defaultLog;
  try {
    // SC04: which modules are on comes first: the load's import check and the `.d.ts` follow it
    const moduleNotes = await applyProjectModules(p);
    const load = await loadScripts(p.deps.loader, purpose);
    p.files = load.files.length;
    applyScriptLoad(p.deps.registry, load);
    const state = scriptsStateOf(load);
    if (p.deps.sceneRegistry) syncProjectComponents(p.deps.sceneRegistry, state.components);
    for (const d of load.diagnostics)
      log('error', `[scripts] ${d.file}:${d.line ?? '?'}:${d.col ?? '?'} ${d.message}`);
    log(
      'info',
      `[scripts] generation ${load.gen}: ${load.files.length} file(s), components ${load.components.map((c) => c.def.id).join(', ') || '(none)'}`,
    );
    emitState(p, {
      ...state,
      diagnostics: [...moduleNotes.map(moduleDiagnostic), ...state.diagnostics],
      modules: moduleListOf(p.deps.registry),
      // main sends a note once, with one generation: keep it for an editor that links later
      notes: [...new Set([...(p.state.notes ?? []), ...load.notes])],
      changed: p.savedDuringLoad && p.deps.playing(),
      // RB02: another load is queued: still loading
      loading: p.waiting !== null,
    });
  } catch (e) {
    const message = `could not load the project scripts: ${e instanceof Error ? e.message : String(e)}`;
    log('error', `[scripts] ${message}`);
    emitState(p, {
      loading: p.waiting !== null,
      diagnostics: [{ file: 'scripts', line: null, col: null, message }],
      // RC02 CC4: the Modules section lists the registry (error state), not "not loaded yet"
      modules: moduleListOf(p.deps.registry),
    });
  }
}

/**
 * Load a new generation (queued after a running one; joins one that has not started). SB05:
 * `purpose` = why (main's gate restarts stopped scripts on `play` only); a join keeps the stronger.
 */
export function reloadScriptProject(
  p: ScriptProject,
  purpose: ScriptLoadPurpose = 'schema',
): Promise<void> {
  p.waitingPurpose = strongerPurpose(p.waitingPurpose, purpose);
  if (p.waiting) return p.waiting;
  if (!p.state.loading) emitState(p, { loading: true });
  const run = p.queue.then(() => runLoad(p));
  p.waiting = run;
  p.queue = run;
  return run;
}

/** A file under scripts/ changed: Play marks `changed`; Edit re-imports for the schema. */
export function noteScriptsChanged(p: ScriptProject): void {
  if (p.state.loading) p.savedDuringLoad = true;
  if (p.deps.playing()) {
    if (!p.state.changed) emitState(p, { changed: true });
    return;
  }
  void reloadScriptProject(p);
}

/**
 * SB05: project code may be running now: a load is under way (top-level code) or the last load
 * has files and `running` (the runner plays them). Main's watchdog acts on a hang only then.
 */
export function scriptProjectLive(p: ScriptProject, running: boolean): boolean {
  return p.state.loading || (running && p.files > 0);
}

/** Stop: a save during the Play is imported now (the schema of Edit). */
export function stopScriptProject(p: ScriptProject): void {
  if (p.state.changed) void reloadScriptProject(p);
}

/** Where a runtime exception of a project script happened (null: not in a project script). */
export function locateScriptProjectError(
  p: ScriptProject,
  e: unknown,
): ReturnType<typeof locateScriptError> {
  return locateScriptError(p.deps.loader, e);
}
