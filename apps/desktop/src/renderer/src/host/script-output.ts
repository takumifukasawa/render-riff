/**
 * SA03 (decision 0022 B / E): the output window's script runner. Scripts run in the output window
 * (same JS realm as the engine), in Play only: a host client that runs before the stage-3 view
 * (which draws the scene the scripts drive) feeds every `HostFrame` to the runner with the scene
 * mirror. The engine service flips Play / Stop (`play.set`) and Restart; an exception is logged
 * on this page and sent to the editor as `script.error` (its Console shows it).
 */
import {
  createScriptRunner,
  execScriptRunner,
  restartScriptRunner,
  setPlayingScriptRunner,
  statusScriptRunner,
  type ModuleRegistry,
  type Scene,
  type ScriptErrorReport,
  type ScriptRunnerStatus,
} from '@render-riff/scene';
import type { ScriptErrorEvent } from './protocol';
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
  logError?: (message: string) => void;
};

export type ScriptOutput = {
  setPlaying(playing: boolean): void;
  restart(): void;
  status(): ScriptRunnerStatus;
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
  const remove = d.addClient({
    order: SCRIPT_CLIENT_ORDER,
    frame: (f) => {
      const scene = d.scene();
      if (scene) execScriptRunner(runner, scene, f);
    },
  });
  return {
    setPlaying: (p) => setPlayingScriptRunner(runner, p),
    restart: () => restartScriptRunner(runner),
    status: () => statusScriptRunner(runner),
    dispose: () => {
      setPlayingScriptRunner(runner, false);
      remove();
    },
  };
}
