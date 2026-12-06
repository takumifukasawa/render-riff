/**
 * SA03 (decision 0022 B / E): the output window's script runner. Scripts run in the output window
 * (same JS realm as the engine), in Play only: a host client that runs before the stage-3 view
 * (which draws the scene the scripts drive) feeds every `HostFrame` to the runner with the scene
 * mirror. The engine service flips Play / Stop (`play.set`) and Restart; an exception is logged
 * on this page and sent to the editor as `script.error` (its Console shows it).
 *
 * SA04 (decision 0022 C): the scripts write an output-local override patch; `view(mirror)` is the
 * mirror as it renders (the effective scene, `effective(authored, patch)`, with its own revision,
 * bumped when the mirror or the patch changes), handed to the stage-3 views instead of the mirror,
 * so meshes / lights / SDF objects / cameras follow script writes every frame without any op
 * crossing the port. The overridden fields go to the editor as `script.overrides` when the set
 * changes ("Driven by script", the Scene view ghosts). Stop / Restart drop the patch.
 */
import {
  createScriptRunner,
  effectiveScriptRunner,
  execScriptRunner,
  overrideFields,
  restartScriptRunner,
  setPlayingScriptRunner,
  statusScriptRunner,
  type ModuleRegistry,
  type Scene,
  type ScriptErrorReport,
  type ScriptRunnerStatus,
} from '@render-riff/scene';
import type { ScriptErrorEvent, ScriptOverridesEvent } from './protocol';
import type { HostClient } from './render-host';

/** Before the stage-3 view (order 0), after the engine service's own client (-100). */
export const SCRIPT_CLIENT_ORDER = -50;

export type ScriptOutputDeps = {
  /** Default: the app-wide module registry. */
  registry?: ModuleRegistry;
  addClient: (c: HostClient) => () => void;
  /** The scene the output renders (null = none yet). */
  scene: () => Scene | null;
  resolveParam: (id: string) => number | undefined;
  emit: (e: ScriptErrorEvent) => void;
  /** SA04: the overridden fields changed (or `resendOverrides`). */
  emitOverrides?: (e: ScriptOverridesEvent) => void;
  logError?: (message: string) => void;
};

/** What `view` needs of the scene mirror (the rest is passed through). */
export type ScriptViewSource = { scene: Scene; revision: number };

export type ScriptOutput = {
  setPlaying(playing: boolean): void;
  restart(): void;
  status(): ScriptRunnerStatus;
  /** SA04: `m` with its authored scene replaced by the effective one (same object while unchanged). */
  view<M extends ScriptViewSource>(m: M): M;
  /** SA04: the overridden fields per entity now. */
  fields(): ScriptOverridesEvent['entities'];
  /** SA04: the entities whose transform the patch overrides (same array while unchanged). */
  transformDriven(): readonly string[];
  /** SA04: send the current fields again (a new editor link). */
  resendOverrides(): void;
  dispose(): void;
};

export function scriptErrorEvent(e: ScriptErrorReport): ScriptErrorEvent {
  return e.kind === 'component'
    ? {
        kind: 'component',
        componentType: e.type,
        entity: e.entity,
        entityName: e.entityName,
        component: e.component,
        stage: e.stage,
        message: e.message,
      }
    : { kind: 'system', module: e.module, stage: e.stage, order: e.order, message: e.message };
}

function logLine(e: ScriptErrorReport): string {
  return e.kind === 'component'
    ? `[script] ${e.type} on ${e.entityName} (${e.entity}/${e.component}): ${e.stage} threw: ${e.message}; this component is off until Restart`
    : `[script] ${e.module} system (${e.stage}, ${e.order}) threw: ${e.message}; skipped until Restart`;
}

export function createScriptOutput(d: ScriptOutputDeps): ScriptOutput {
  const logError = d.logError ?? ((m: string) => console.error(m));
  const runner = createScriptRunner({
    ...(d.registry ? { registry: d.registry } : {}),
    resolveParam: d.resolveParam,
    onError: (e) => {
      logError(logLine(e));
      if (e.kind === 'component' && e.error instanceof Error && e.error.stack)
        console.debug(e.error.stack);
      d.emit(scriptErrorEvent(e));
    },
  });
  // the fields last sent (a key of ids + fields: the set, not the values)
  let sentKey = '[]';
  let sent: ScriptOverridesEvent['entities'] = [];
  let driven: readonly string[] = [];
  const sendOverrides = (force: boolean) => {
    const entities = overrideFields(runner.overrides);
    const key = JSON.stringify(entities);
    if (!force && key === sentKey) return;
    if (key !== sentKey)
      driven = entities
        .filter((e) => e.fields.some((f) => f.startsWith('transform.')))
        .map((e) => e.id);
    sentKey = key;
    sent = entities;
    d.emitOverrides?.({ entities: sent });
  };
  const remove = d.addClient({
    order: SCRIPT_CLIENT_ORDER,
    frame: (f) => {
      const scene = d.scene();
      if (scene) execScriptRunner(runner, scene, f);
      sendOverrides(false);
    },
  });
  // the view: rebuilt when the mirror (object / scene / revision) or the patch changes
  let cache: {
    from: ScriptViewSource;
    scene: Scene;
    revision: number;
    patch: number;
    out: ScriptViewSource;
  } | null = null;
  let viewRevision = 0;
  const view = <M extends ScriptViewSource>(m: M): M => {
    const patch = runner.overrides.revision;
    if (
      cache &&
      cache.from === m &&
      cache.scene === m.scene &&
      cache.revision === m.revision &&
      cache.patch === patch
    )
      return cache.out as M;
    const out: M = {
      ...m,
      scene: effectiveScriptRunner(runner, m.scene),
      revision: ++viewRevision,
    };
    cache = { from: m, scene: m.scene, revision: m.revision, patch, out };
    return out;
  };
  return {
    setPlaying: (p) => {
      setPlayingScriptRunner(runner, p);
      sendOverrides(false);
    },
    restart: () => {
      restartScriptRunner(runner);
      sendOverrides(false);
    },
    status: () => statusScriptRunner(runner),
    view,
    fields: () => overrideFields(runner.overrides),
    transformDriven: () => driven,
    resendOverrides: () => sendOverrides(true),
    dispose: () => {
      setPlayingScriptRunner(runner, false);
      remove();
    },
  };
}
