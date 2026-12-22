/**
 * TS05b: the engine service's project scripts (SB02) and component script runner (SA03): the
 * project's scripts/** loaded into the module registry, the script API's warn sink and iPhone
 * source, the script output on the scene mirror, and the SB02 first load + SB05 heartbeat.
 * Created by host/engine-service.ts, which hands `scripts` / `scriptProject` to the other sections.
 */
import type { PreloadApi } from '../../../../shared/preload-api';
import { SCRIPT_HEARTBEAT_MS, type ScriptLoadPurpose } from '../../../../shared/script-safety';
import {
  iphoneInput,
  isModuleActive,
  MIDI_MODULE,
  moduleRegistry,
  setIphoneSource,
  setScriptWarnSink,
} from '@render-riff/scene';
import { createScriptLoader } from '../../scripts/script-loader';
import { appSceneRegistry } from '../../scene/app-registry';
import { createScriptOutput, type ScriptOutput } from '../script-output';
import {
  createScriptProject,
  locateScriptProjectError,
  noteScriptsChanged,
  reloadScriptProject,
  scriptProjectLive,
  type ScriptProject,
} from '../script-project';
import { addClientRenderHost, type RenderHost } from '../render-host';
import type { EngineContext } from './context';
import type { MidiInput } from '../../midi/midi-input';

export type ScriptsDeps = {
  host: RenderHost;
  /** SB02: the project scripts loader (absent = no project scripts: only the app's modules run). */
  api: PreloadApi['scripts'] | undefined;
  setInterval?: ((cb: () => void, ms: number) => unknown) | undefined;
  /** Decision 0042 §4: opened / closed with the `render-riff/midi` module at each script load. */
  midi?: Pick<MidiInput, 'setEnabled'> | undefined;
  /** F6-4: the URL a project script is imported from (absent = the app's `rr-script:` scheme). */
  scriptUrl?: ((gen: number, path: string) => string) | undefined;
};

export type ScriptsFeature = {
  readonly scripts: ScriptOutput;
  /** Null without the loader. */
  readonly scriptProject: ScriptProject | null;
  /** SB02: the first load (props schemas, diagnostics), then every save; SB05 heartbeat. */
  startProject(): void;
  /** RC01 (C5): the runner leaves the frame loop; the warn sink / iPhone source are cleared. */
  dispose(): void;
};

export function createScripts(ctx: EngineContext, deps: ScriptsDeps): ScriptsFeature {
  const { endpoint } = ctx;
  const api = deps.api;
  // SB02 (decision 0022 E): the project's scripts/** loaded into the module registry (`project`)
  const scriptProject = api
    ? createScriptProject({
        loader: createScriptLoader({
          api,
          registry: moduleRegistry,
          ...(deps.scriptUrl ? { scriptUrl: deps.scriptUrl } : {}),
        }),
        registry: moduleRegistry,
        sceneRegistry: appSceneRegistry, // SB03
        ...(api.moduleConfig ? { moduleConfig: () => api.moduleConfig!() } : {}), // SC04
        playing: () => ctx.playing,
        emit: (e) => {
          endpoint.emit({ type: 'scripts.state', ...e });
          // the module config was just applied to the registry (SC04)
          deps.midi?.setEnabled(isModuleActive(moduleRegistry, MIDI_MODULE));
        },
      })
    : null;
  // SC01 (decision 0022 D): the iPhone module (`render-riff/iphone`) reads the phone from the
  // stage-3 view's capture (no view: disconnected); its IphoneCamera poses the iPhone Camera
  // SC04: warnings of the script API (vfx burst no-ops, reserved hooks) reach the editor's Console
  setScriptWarnSink((message) => endpoint.emit({ type: 'script.warn', message }));
  setIphoneSource(
    iphoneInput,
    () => ctx.runtime?.iphoneFeed() ?? { pose: null, state: 'disconnected' },
  );
  // SA03 (decision 0022 B / E): the component scripts run here, in Play only, on the scene mirror
  const scripts = createScriptOutput({
    ...(scriptProject
      ? {
          reload: (purpose: ScriptLoadPurpose) => reloadScriptProject(scriptProject, purpose),
          locate: (e: unknown) => locateScriptProjectError(scriptProject, e),
        }
      : {}),
    addClient: (c) => addClientRenderHost(deps.host, c),
    scene: () => (ctx.sceneMirror.source === 'none' ? null : ctx.sceneMirror.scene),
    resolveParam: (id) => {
      const v = ctx.runtime?.readParam(id) ?? deps.host.post.values()[id];
      return typeof v === 'number' ? v : undefined;
    },
    emit: (e) => endpoint.emit({ type: 'script.error', ...e }),
    // SA04: the overridden fields ("Driven by script", the locked gizmo tools), on change only
    emitOverrides: (e) => endpoint.emit({ type: 'script.overrides', ...e }),
    // SA04b: their effective values (the inspector's read-only rows; throttled)
    emitValues: (e) => endpoint.emit({ type: 'script.values', ...e }),
    // SB05: Panic Safe stops the scripts (until a Play / Restart made with Safe off)
    safe: () => deps.host.panic.mode() === 'bypass',
    // SC04b: `render-riff/vfx` bursts go to the stage-3 view's VFX lanes (none while it is closed)
    burst: (lane, n) => ctx.runtime?.burstVfx(lane, n) ?? false,
    // RC01: a Restart / Stop ends the run's bursts that no lane step consumed yet; a burst needs a live capture
    clearBursts: () => ctx.runtime?.clearBursts(),
    captureLive: () => ctx.runtime?.captureLive() ?? false,
  });

  const startProject = (): void => {
    // --- SB02: project scripts: the first load (props schemas, diagnostics), then every save ------
    if (scriptProject && api) {
      api.onChanged(() => noteScriptsChanged(scriptProject));
      // SB05: main's watchdog hears this page every second (before the first load: its top-level
      // code may hang the page); `live` = project code may be running now
      const beat = () => api.heartbeat(scriptProjectLive(scriptProject, scripts.running()));
      beat();
      (deps.setInterval ?? ((cb, ms) => setInterval(cb, ms)))(beat, SCRIPT_HEARTBEAT_MS);
      void reloadScriptProject(scriptProject);
    }
  };

  return {
    scripts,
    scriptProject,
    startProject,
    dispose: () => {
      scripts.dispose();
      setScriptWarnSink(null);
      setIphoneSource(iphoneInput, null);
    },
  };
}
