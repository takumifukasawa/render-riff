/**
 * Engine side of the UI <-> engine protocol (T403, decision 0011 #2 / #3). Owns what the React
 * tree used to reach into directly: the stage-1 apply controller (compile -> Engine, RevisionGate),
 * the editable-function apply dispatch (stage 1 / VFX lanes / field), the compiler restart, the
 * MIDI slot mirror (+ param bindings), the stage-3 runtime (open state, input, params, HUD) and the
 * 4 Hz HUD tick. Everything arrives as protocol messages on `endpoint`; nothing here imports React.
 */
import { MONITOR_NAMES, type MonitorName } from '../../../shared/monitors';
import type { PreloadApi, SketchApi } from '../../../shared/preload-api';
import { parseLastGood, type LastGood, type LastGoodParam } from '../../../shared/last-good';
import {
  type ParamValue,
  setParamAny,
  createParamRegistry,
  registerParamSet,
  createControlBindings,
  applyControlSlots,
} from '@render-riff/params';
import { DEFAULT_MIDI_TARGETS } from '../midi/targets';

type CompilerApi = PreloadApi['compiler'];
import type { EditorDiagnostic } from '../editor/diagnostics';
import {
  FIELD_FUNCTION_ID,
  FREE_PARTICLES_FUNCTION_ID,
  POST_FULLPASS_FUNCTION_ID,
  POST_GRADE_FUNCTION_ID,
  laneFunctionId,
  laneFunctions,
} from '../editor/functions/app-functions';
import type { Engine } from '../engine/engine';
import {
  getStatusEngine,
  subscribeEngine,
  applyComputeEngine,
  supersedeEngine,
  setMidiSourceEngine,
  stopEngine,
  initEngine,
  startEngine,
  getStatsEngine,
} from '../engine/engine';
import type { EngineStatus } from '../engine/status';
import {
  createApplyController,
  type ApplyController,
  type ApplyOutcome,
} from '../live/apply-controller';
import {
  createApplyMetrics,
  subscribeApplyMetrics,
  samplesApplyMetrics,
  beginRunApplyMetrics,
} from '../live/apply-metrics';
import { MEASURE_COUNT, runMeasure } from '../live/measure';
import { applyFieldUpdate } from '../stage3/field/active-field';
import { createStage3Runtime, STAGE3_AUTOSHOW, type Stage3Runtime } from '../stage3/stage3-runtime';
import { applyLaneUpdate } from '../stage3/vfx/active-layer';
import {
  createUserPassApply,
  loadGradeLut,
  type LutStatus,
  type UserPassApply,
} from './user-passes';
import { attachStage3Input } from '../stage3/view/input';
import {
  DEFAULT_SCENE_SETTINGS,
  mergeSceneSettings,
  type SceneViewSettings,
} from '../stage3/view/scene-view';
import { openMonitorWindow, type MonitorWindow, type OpenMonitorOptions } from './monitor-windows';
import type { EngineCommand, FunctionApplied, MidiStateEvent } from './protocol';
import type { MidiInput } from '../midi/midi-input';
import type { RenderHost } from './render-host';
import {
  onDeviceRestoredRenderHost,
  setRenderResolutionRenderHost,
  statsRenderHost,
} from './render-host';
import type { OutputSurfaces, SurfaceName } from './surfaces';
import { canvasOutputSurfaces, subscribeOutputSurfaces, attachOutputSurfaces } from './surfaces';
import type { EngineEndpoint } from './transport';

const SKETCH = 'default';
const SKETCH_PATH = `sketches/${SKETCH}/acceleration.glsl`;
const HUD_MS = 250;
const MIDI_SLOTS = 16;

export interface EngineServiceDeps {
  endpoint: EngineEndpoint;
  host: RenderHost;
  engine: Engine;
  surfaces: OutputSurfaces;
  compiler: CompilerApi | undefined;
  sketch: SketchApi | undefined;
  /** Last-good persistence (T410): absent = nothing is saved or restored. */
  lastGood?: PreloadApi['lastGood'] | undefined;
  /** Capture debug view open at start (dev flag VITE_CAPTURE_DEBUG_AUTOSHOW). */
  captureDebugOpen?: boolean;
  /** Stage-3 view open at start (dev flag VITE_CAMERA_VIEW). */
  stage3Open?: boolean;
  setInterval?: (cb: () => void, ms: number) => unknown;
  /**
   * Posts a command through the transport as the UI would (boot: the client's `send`). The scene
   * monitor's DOM input goes this way, as `scene.input` messages. Default: handled in place.
   */
  sendCommand?: (cmd: EngineCommand) => void;
  /**
   * The output side's MIDI input (T411: Web MIDI is read in the output window). Its slots drive
   * the same mirror as `midi.slots`; its state goes to the editor as `midi.state`.
   */
  midi?: MidiSource;
  /** Monitor window opener (tests); default host/monitor-windows.ts on this page. */
  openMonitor?: (
    name: MonitorName,
    o: Pick<OpenMonitorOptions, 'onClosed'>,
  ) => MonitorWindow | null;
}

/** What the service needs of the MIDI input (midi/midi-input.ts `MidiInput`). */
export type MidiSource = Pick<
  MidiInput,
  'slots' | 'onMidiSlots' | 'getState' | 'subscribe' | 'startLearn' | 'cancelLearn' | 'resetMapping'
>;

/** Slot meters in the editor: at most this often (ms). */
const MIDI_STATE_MS = 33;

export interface EngineService {
  /** The stage-1 apply controller (null without the compiler API). Test hooks / measure only. */
  readonly controller: ApplyController | null;
  readonly engine: Engine;
  /** T409: apply of the post chain's user pipelines (null without the compiler API). */
  readonly userPasses: UserPassApply | null;
  stage3(): Stage3Runtime | null;
  /** Resolves once the saved last-good document was applied (or there was none). */
  readonly restored: Promise<void>;
}

/** Wait (bounded) until the engine has a running / ready GPU state (init done). */
function whenEngineReady(engine: Engine, timeoutMs: number): Promise<boolean> {
  const ready = (s: EngineStatus) => s.state === 'ready' || s.state === 'running';
  if (ready(getStatusEngine(engine))) return Promise.resolve(true);
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      off();
      resolve(false);
    }, timeoutMs);
    const off = subscribeEngine(engine, (s) => {
      if (!ready(s)) return;
      clearTimeout(t);
      off();
      resolve(true);
    });
  });
}

export function startEngineService(d: EngineServiceDeps): EngineService {
  const { endpoint, engine } = d;
  const emitDiagnostics = (id: string, list: readonly EditorDiagnostic[]) =>
    endpoint.emit({ type: 'function.diagnostics', id, diagnostics: [...list] });

  // --- stage-1 apply controller ------------------------------------------------------------
  const compiler = d.compiler;
  const controller: ApplyController | null = compiler
    ? createApplyController({
        compile: (req) => compiler.compile(req),
        applyCompute: (wgsl, revision) => applyComputeEngine(engine, wgsl, revision),
        supersede: (revision) => supersedeEngine(engine, 'compute', revision),
        onDiagnostics: (list) => emitDiagnostics(FREE_PARTICLES_FUNCTION_ID, list),
        sketchPath: SKETCH,
        displayPath: SKETCH_PATH,
        metrics: createApplyMetrics(
          256,
          import.meta.env['VITE_APPLY_METRICS'] === '1' ? (line) => console.info(line) : null,
        ),
      })
    : null;
  if (controller?.metrics)
    subscribeApplyMetrics(controller?.metrics, () =>
      endpoint.emit({ type: 'apply.metrics', samples: samplesApplyMetrics(controller.metrics) }),
    );

  // --- editable functions (engine-side dispatch; ids from app-functions.ts) ------------------
  const appliers = new Map<string, (text: string) => Promise<ApplyOutcome | null>>();
  appliers.set(FREE_PARTICLES_FUNCTION_ID, async (text) =>
    controller ? controller.apply(text) : null,
  );
  for (const fn of laneFunctions()) {
    const laneId = fn.id.slice('vfx.'.length, -'.update'.length);
    if (laneFunctionId(laneId) !== fn.id) throw new Error(`unexpected lane function id ${fn.id}`);
    appliers.set(fn.id, (text) => applyLaneUpdate(laneId, text));
  }
  appliers.set(FIELD_FUNCTION_ID, (text) => applyFieldUpdate(text));

  // T409: the post chain's user pipelines (grade slot, full fragment pass) live on the host
  const userPasses = compiler
    ? createUserPassApply({
        host: d.host,
        compile: (req) => compiler.compile(req),
        onDiagnostics: emitDiagnostics,
      })
    : null;
  if (userPasses) {
    for (const id of [POST_GRADE_FUNCTION_ID, POST_FULLPASS_FUNCTION_ID])
      appliers.set(id, async (text) => (await userPasses.apply(id, text)) ?? null);
  }
  d.host.user.inputs.midi = () => midi;

  // --- last-good persistence (T410): sources that went live + the param values ----------------
  // `applied` = the text of every function whose apply succeeded; `paramState` = the last known
  // value of every param (host post params + the stage-3 HUD params, kept while the view is closed).
  const applied = new Map<string, string>();
  const paramState: Record<string, LastGoodParam> = {};
  let savedParams = '';
  let lastSaveAt = -Infinity;
  const lastGoodApi = d.lastGood;
  const readParams = (): void => {
    for (const [id, v] of Object.entries(d.host.post.values())) paramState[id] = v as LastGoodParam;
    const hud = runtime?.snapshot().params;
    if (hud) for (const [id, v] of Object.entries(hud)) paramState[id] = v as LastGoodParam;
  };
  const saveLastGood = (): void => {
    if (!lastGoodApi) return;
    readParams();
    const doc: LastGood = {
      version: 1,
      sources: Object.fromEntries(applied),
      params: { ...paramState },
    };
    savedParams = JSON.stringify(doc.params);
    lastSaveAt = Date.now();
    lastGoodApi.save(doc).catch((e: unknown) => console.warn('[engine] last-good save failed', e));
  };
  /** Param changes between applies (HUD, MIDI): saved at most once a second. */
  const saveParamsIfChanged = (): void => {
    if (!lastGoodApi || Date.now() - lastSaveAt < 1000) return;
    readParams();
    if (JSON.stringify(paramState) !== savedParams) saveLastGood();
  };

  endpoint.handle('function.apply', async ({ id, text }): Promise<FunctionApplied> => {
    const apply = appliers.get(id);
    if (!apply) throw new Error(`unknown function ${id}`);
    const o = await apply(text);
    if (o?.status === 'applied') {
      applied.set(id, text);
      saveLastGood();
    }
    return o === null
      ? { id, revision: null, status: 'queued', diagnostics: null }
      : {
          id,
          revision: o.revision,
          status: o.status,
          diagnostics: o.diagnostics ? [...o.diagnostics] : null,
        };
  });
  endpoint.handle('compiler.restart', async () => {
    await compiler?.restart();
    return { ok: true };
  });

  // --- MIDI mirror ---------------------------------------------------------------------------
  const midi = new Float32Array(MIDI_SLOTS);
  const midiListeners = new Set<(s: Float32Array) => void>();
  setMidiSourceEngine(engine, () => midi);
  const setSlots = (slots: ArrayLike<number>) => {
    for (let i = 0; i < MIDI_SLOTS; i++) midi[i] = slots[i] ?? 0;
    for (const l of [...midiListeners]) l(midi);
  };
  endpoint.onCommand('midi.slots', ({ slots }) => setSlots(slots));
  // T411: the output window's own Web MIDI input
  const midiIn = d.midi;
  const midiState = (): MidiStateEvent => {
    const st = midiIn!.getState();
    return {
      status: st.status,
      devices: st.devices.map((x) => ({ id: x.id, name: x.name })),
      mapping: st.mapping.map((b) => (b ? { ...b } : null)),
      learning: st.learning,
      slots: Array.from(midiIn!.slots),
    };
  };
  const emitMidi = () => {
    if (midiIn) endpoint.emit({ type: 'midi.state', ...midiState() });
  };
  if (midiIn) {
    let midiTimer: ReturnType<typeof setTimeout> | null = null;
    midiIn.onMidiSlots((slots) => {
      setSlots(slots);
      midiTimer ??= setTimeout(() => {
        midiTimer = null;
        emitMidi();
      }, MIDI_STATE_MS);
    });
    midiIn.subscribe(() => emitMidi());
    setSlots(midiIn.slots);
  }
  endpoint.onCommand('midi.learn', ({ slot }) => {
    if (slot === null) midiIn?.cancelLearn();
    else midiIn?.startLearn(slot);
  });
  endpoint.onCommand('midi.resetMapping', () => midiIn?.resetMapping());

  // --- engine status + stage-1 surface -------------------------------------------------------
  endpoint.emit({ type: 'engine.status', status: getStatusEngine(engine) });
  subscribeEngine(engine, (status) => endpoint.emit({ type: 'engine.status', status }));
  const attachStage1 = (canvas: HTMLCanvasElement | null) => {
    if (!canvas) {
      stopEngine(engine);
      return;
    }
    // init() is idempotent for the same canvas; a new canvas is reconfigured on the same device.
    initEngine(engine, canvas).catch(() => {}); // failure is surfaced via status
    startEngine(engine);
  };

  // --- stage 3 -------------------------------------------------------------------------------
  let stage3Open = d.stage3Open ?? STAGE3_AUTOSHOW;
  let runtime: Stage3Runtime | null = null;
  let sceneSettings: SceneViewSettings = { ...DEFAULT_SCENE_SETTINGS };
  const MONITOR_SURFACE: Record<MonitorName, SurfaceName> = {
    game: 'gameMonitor',
    scene: 'sceneMonitor',
  };
  const syncMonitors = () => {
    for (const m of MONITOR_NAMES)
      runtime?.setMonitor(m, canvasOutputSurfaces(d.surfaces, MONITOR_SURFACE[m]));
  };
  const syncStage3 = () => {
    const canvas = canvasOutputSurfaces(d.surfaces, 'stage3');
    if (stage3Open && canvas && !runtime) {
      runtime = createStage3Runtime({
        canvas,
        host: d.host,
        engine,
        compile: compiler ? (req) => compiler.compile(req) : null,
        sketch: d.sketch,
        midiSlots: () => midi,
        onMidiSlots: (cb) => {
          midiListeners.add(cb);
          return () => void midiListeners.delete(cb);
        },
        onDiagnostics: emitDiagnostics,
        sceneSettings: () => sceneSettings,
      });
      // A new runtime starts from its defaults: bring back the saved / last known values.
      for (const [id, v] of Object.entries(paramState)) {
        if (!id.startsWith('bloom.') && !id.startsWith('tonemap.'))
          runtime.setParam(id, v as ParamValue);
      }
      syncMonitors();
    } else if (runtime && (!stage3Open || !canvas)) {
      runtime.dispose();
      runtime = null;
    }
  };
  const setStage3Open = (open: boolean) => {
    if (open === stage3Open) return;
    stage3Open = open;
    syncStage3();
    endpoint.emit({ type: 'stage3.open', open });
  };
  endpoint.emit({ type: 'stage3.open', open: stage3Open });
  endpoint.onCommand('stage3.toggle', () => setStage3Open(!stage3Open));
  endpoint.onCommand('stage3.setOpen', ({ open }) => setStage3Open(open));
  endpoint.onCommand('stage3.input', ({ input }) => runtime?.input(input));
  endpoint.onCommand('stage3.orientationMode', ({ mode }) => runtime?.setOrientationMode(mode));
  endpoint.onCommand('field.action', ({ action }) => runtime?.fieldAction(action));
  endpoint.onCommand('free.reanchor', () => runtime?.reanchorFree());
  endpoint.onCommand('param.set', ({ id, value }) => {
    // host post params (`bloom.*`, `tonemap.*`, T407) exist without the stage-3 view
    if (d.host.post.set(id, value)) return;
    if (id.startsWith('panic.')) {
      setParamAny(d.host.panic.set, id.slice('panic.'.length), value);
      return;
    }
    if (!runtime?.setParam(id, value))
      console.warn(`[engine] param.set: no param ${id} (stage-3 view closed?)`);
  });

  let lut: LutStatus = { path: '', error: '' };
  endpoint.onCommand('grade.lut', ({ path }) => {
    void loadGradeLut(d.host, d.sketch, path).then((status) => {
      lut = status;
      if (status.error) console.warn(`[post] grade.lut: ${status.error}`);
    });
  });

  subscribeOutputSurfaces(d.surfaces, (name, canvas) => {
    if (name === 'stage1') attachStage1(canvas);
    else if (name === 'gameMonitor') runtime?.setMonitor('game', canvas);
    else if (name === 'sceneMonitor') runtime?.setMonitor('scene', canvas);
    else syncStage3();
  });
  const s1 = canvasOutputSurfaces(d.surfaces, 'stage1');
  if (s1) attachStage1(s1);
  syncStage3();

  // --- device recovery (T410): the Engine restores itself (order -10); the stage-3 runtime has no
  // state worth migrating (sources live in active-layer / active-field, which hand a new layer /
  // pass the last good text where the newest failed; params in `paramState`), so it is closed and
  // opened again on the new device -------------------------------------------------------------
  onDeviceRestoredRenderHost(d.host, () => {
    readParams(); // (the HUD tick may be up to 250 ms behind the loss)
    if (runtime) {
      runtime.dispose();
      runtime = null;
    }
    syncStage3();
    // T409: the user pipelines belonged to the lost device; build them again from the last-good
    // sources. Not awaited: an apply resolves at a frame boundary and the loop restarts after
    // the restore handlers (the passes draw their defaults until the swap).
    for (const id of [POST_GRADE_FUNCTION_ID, POST_FULLPASS_FUNCTION_ID]) {
      const text = applied.get(id);
      if (text !== undefined)
        void appliers
          .get(id)?.(text)
          .catch(() => null);
    }
  });

  // --- panic action (T410): works with the editor / stage-3 view in any state --------------------
  endpoint.onCommand('panic.set', ({ mode }) => d.host.panic.setMode(mode));
  endpoint.onCommand('panic.toggle', ({ mode }) => d.host.panic.toggle(mode));
  // MIDI -> `panic.mode` (only that target: the stage-3 view binds the rest, and only while open)
  const panicRegistry = createParamRegistry();
  registerParamSet(panicRegistry, d.host.panic.set);
  const panicTargets = DEFAULT_MIDI_TARGETS.map((t) => (t?.startsWith('panic.') ? t : null));
  const panicBindings = createControlBindings(panicRegistry, panicTargets, midi);
  midiListeners.add((slots) => applyControlSlots(panicBindings, slots));

  // --- monitor windows + scene view (T421) ---------------------------------------------------
  const monitors = new Map<MonitorName, { win: MonitorWindow; detach: () => void }>();
  const emitMonitors = () =>
    endpoint.emit({
      type: 'monitor.state',
      open: { game: monitors.has('game'), scene: monitors.has('scene') },
      scene: { ...sceneSettings },
    });
  const sendCommand =
    d.sendCommand ??
    ((cmd: EngineCommand) => {
      if (cmd.type === 'scene.input') runtime?.sceneInput(cmd.input);
    });
  const openMonitor = d.openMonitor ?? ((name, o) => openMonitorWindow(name, o));
  const closeMonitor = (m: MonitorName, closeWindow: boolean) => {
    const e = monitors.get(m);
    if (!e) return;
    monitors.delete(m);
    e.detach();
    if (closeWindow) e.win.close();
    emitMonitors();
  };
  const setMonitorOpen = (m: MonitorName, open: boolean) => {
    if (!open) return closeMonitor(m, true);
    if (monitors.has(m)) return;
    const win = openMonitor(m, { onClosed: () => closeMonitor(m, false) });
    if (!win) {
      console.warn(`[engine] monitor ${m}: window.open refused`);
      return;
    }
    const unInput =
      m === 'scene'
        ? attachStage3Input(
            win.canvas,
            (input) => sendCommand({ type: 'scene.input', input }),
            () => 'free',
            win.window,
          )
        : () => {};
    const unSurface = attachOutputSurfaces(d.surfaces, MONITOR_SURFACE[m], win.canvas);
    monitors.set(m, {
      win,
      detach: () => {
        unInput();
        unSurface();
      },
    });
    emitMonitors();
  };
  emitMonitors();
  endpoint.onCommand('monitor.setOpen', ({ monitor, open }) => setMonitorOpen(monitor, open));
  endpoint.onCommand('scene.input', ({ input }) => runtime?.sceneInput(input));
  endpoint.onCommand('scene.settings', ({ settings }) => {
    sceneSettings = mergeSceneSettings(sceneSettings, settings);
    runtime?.setSceneSettings(sceneSettings);
    emitMonitors();
  });
  // The monitors' canvases die with this page: close their windows with it.
  globalThis.addEventListener?.('pagehide', () => {
    for (const m of [...monitors.keys()]) closeMonitor(m, true);
  });

  // --- render resolution (all views) ---------------------------------------------------------
  endpoint.onCommand('render.resolution', ({ preset }) =>
    setRenderResolutionRenderHost(d.host, preset),
  );

  // --- dev: measure --------------------------------------------------------------------------
  let measured = false;
  endpoint.onCommand('dev.measure', ({ count }) => {
    if (measured || !controller || count <= 0) return;
    measured = true;
    void runMeasure(
      {
        apply: (text) => controller.apply(text),
        frames: () => getStatsEngine(engine).frames,
        beginRun: (id) => beginRunApplyMetrics(controller.metrics, id),
        samples: (runId) => samplesApplyMetrics(controller.metrics, runId),
        meta: () => ({
          ...window.api?.versions,
          particleCount: getStatsEngine(engine).particleCount,
        }),
      },
      count,
    );
  });

  // --- capture debug view (a dev view in the output window; T411) ----------------------------
  let captureDebugOpen = d.captureDebugOpen ?? false;
  endpoint.onCommand('captureDebug.toggle', () => {
    captureDebugOpen = !captureDebugOpen;
    endpoint.emit({ type: 'captureDebug.open', open: captureDebugOpen });
  });

  // --- connect snapshot (T411): a window that (re)connects gets the current state ---------------
  const emitSources = () =>
    endpoint.emit({ type: 'sources.current', sources: Object.fromEntries(applied) });
  endpoint.onConnect(() => {
    endpoint.emit({ type: 'engine.status', status: getStatusEngine(engine) });
    endpoint.emit({ type: 'stage3.open', open: stage3Open });
    emitMonitors();
    if (controller)
      endpoint.emit({ type: 'apply.metrics', samples: samplesApplyMetrics(controller.metrics) });
    emitMidi();
    emitSources();
    endpoint.emit({ type: 'captureDebug.open', open: captureDebugOpen });
  });

  // --- HUD tick ------------------------------------------------------------------------------
  const every = d.setInterval ?? ((cb, ms) => setInterval(cb, ms));
  every(() => {
    const s = getStatsEngine(engine);
    endpoint.emit({
      type: 'hud.tick',
      engine: {
        fps: s.fps,
        frames: s.frames,
        particleCount: s.particleCount,
        computeRevision: s.computeRevision,
        host: statsRenderHost(d.host),
        post: {
          ...d.host.post.values(),
          'grade.lut.path': lut.path,
          'grade.lut.error': lut.error,
        },
      },
      stage3: runtime?.snapshot() ?? null,
    });
    saveParamsIfChanged();
  }, HUD_MS);

  // --- restore the last-good document at start (T410) -------------------------------------------
  // Params first (the post chain applies at once; stage-3 params wait in `paramState` for the
  // view), then the sources through the normal apply path (compile, RevisionGate, swap at a frame
  // boundary). Skipped in `npm run measure` runs: they time scripted applies on the defaults.
  const restored: Promise<void> =
    lastGoodApi && MEASURE_COUNT <= 0
      ? (async () => {
          const saved = parseLastGood(await lastGoodApi.load().catch(() => null));
          if (!saved) return;
          for (const [id, v] of Object.entries(saved.params)) {
            paramState[id] = v;
            try {
              d.host.post.set(id, v as ParamValue);
            } catch {
              /* a stale value: the defaults stand */
            }
          }
          for (const [id, v] of Object.entries(saved.sources)) applied.set(id, v);
          if (!(await whenEngineReady(engine, 30_000))) return;
          for (const [id, text] of Object.entries(saved.sources)) {
            const apply = appliers.get(id);
            if (!apply) continue;
            const o = await apply(text).catch(() => null);
            if (o && o.status !== 'applied' && o.status !== 'stale') applied.delete(id);
          }
          emitSources(); // the editor shows the running code, not only the file text
          console.info(
            `[engine] last-good restored: ${Object.keys(saved.sources).length} sources, ${Object.keys(saved.params).length} params`,
          );
        })()
      : Promise.resolve();

  return { controller, engine, userPasses, stage3: () => runtime, restored };
}
