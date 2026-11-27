/**
 * Engine side of the UI <-> engine protocol (T403, decision 0011 #2 / #3). Owns what the React
 * tree used to reach into directly: the stage-1 apply controller (compile -> Engine, RevisionGate),
 * the editable-function apply dispatch (stage 1 / VFX lanes / field), the compiler restart, the
 * MIDI slot mirror (+ param bindings), the stage-3 runtime (open state, input, params, HUD) and the
 * 4 Hz HUD tick. Everything arrives as protocol messages on `endpoint`; nothing here imports React.
 */
import type { PreloadApi, SketchApi } from '../../../shared/preload-api';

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
  createApplyController,
  type ApplyController,
  type ApplyOutcome,
} from '../live/apply-controller';
import { ApplyMetrics } from '../live/apply-metrics';
import { runMeasure } from '../live/measure';
import { applyFieldUpdate } from '../stage3/field/active-field';
import { createStage3Runtime, STAGE3_AUTOSHOW, type Stage3Runtime } from '../stage3/stage3-runtime';
import { applyLaneUpdate } from '../stage3/vfx/active-layer';
import {
  createUserPassApply,
  loadGradeLut,
  restoreUserPassSources,
  type LutStatus,
  type UserPassApply,
} from './user-passes';
import type { FunctionApplied } from './protocol';
import type { RenderHost } from './render-host';
import type { OutputSurfaces } from './surfaces';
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
  /** Stage-3 view open at start (dev flag VITE_CAMERA_VIEW). */
  stage3Open?: boolean;
  setInterval?: (cb: () => void, ms: number) => unknown;
}

export interface EngineService {
  /** The stage-1 apply controller (null without the compiler API). Test hooks / measure only. */
  readonly controller: ApplyController | null;
  readonly engine: Engine;
  /** T409: apply of the post chain's user pipelines (null without the compiler API). */
  readonly userPasses: UserPassApply | null;
  stage3(): Stage3Runtime | null;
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
        applyCompute: (wgsl, revision) => engine.applyCompute(wgsl, revision),
        supersede: (revision) => engine.supersede('compute', revision),
        onDiagnostics: (list) => emitDiagnostics(FREE_PARTICLES_FUNCTION_ID, list),
        sketchPath: SKETCH,
        displayPath: SKETCH_PATH,
        metrics: new ApplyMetrics(
          256,
          import.meta.env['VITE_APPLY_METRICS'] === '1' ? (line) => console.info(line) : null,
        ),
      })
    : null;
  controller?.metrics.subscribe(() =>
    endpoint.emit({ type: 'apply.metrics', samples: controller.metrics.samples() }),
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
    void restoreUserPassSources(d.sketch, userPasses);
  }
  d.host.user.inputs.midi = () => midi;

  endpoint.handle('function.apply', async ({ id, text }): Promise<FunctionApplied> => {
    const apply = appliers.get(id);
    if (!apply) throw new Error(`unknown function ${id}`);
    const o = await apply(text);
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
  engine.setMidiSource(() => midi);
  endpoint.onCommand('midi.slots', ({ slots }) => {
    for (let i = 0; i < MIDI_SLOTS; i++) midi[i] = slots[i] ?? 0;
    for (const l of [...midiListeners]) l(midi);
  });

  // --- engine status + stage-1 surface -------------------------------------------------------
  endpoint.emit({ type: 'engine.status', status: engine.getStatus() });
  engine.subscribe((status) => endpoint.emit({ type: 'engine.status', status }));
  const attachStage1 = (canvas: HTMLCanvasElement | null) => {
    if (!canvas) {
      engine.stop();
      return;
    }
    // init() is idempotent for the same canvas; a new canvas is reconfigured on the same device.
    engine.init(canvas).catch(() => {}); // failure is surfaced via status
    engine.start();
  };

  // --- stage 3 -------------------------------------------------------------------------------
  let stage3Open = d.stage3Open ?? STAGE3_AUTOSHOW;
  let runtime: Stage3Runtime | null = null;
  const syncStage3 = () => {
    const canvas = d.surfaces.get('stage3');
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
      });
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

  d.surfaces.subscribe((name, canvas) => {
    if (name === 'stage1') attachStage1(canvas);
    else syncStage3();
  });
  const s1 = d.surfaces.get('stage1');
  if (s1) attachStage1(s1);
  syncStage3();

  // --- render resolution (all views) ---------------------------------------------------------
  endpoint.onCommand('render.resolution', ({ preset }) => d.host.setRenderResolution(preset));

  // --- dev: measure --------------------------------------------------------------------------
  let measured = false;
  endpoint.onCommand('dev.measure', ({ count }) => {
    if (measured || !controller || count <= 0) return;
    measured = true;
    void runMeasure(
      {
        apply: (text) => controller.apply(text),
        frames: () => engine.getStats().frames,
        beginRun: (id) => controller.metrics.beginRun(id),
        samples: (runId) => controller.metrics.samples(runId),
        meta: () => ({ ...window.api?.versions, particleCount: engine.getStats().particleCount }),
      },
      count,
    );
  });

  // --- HUD tick ------------------------------------------------------------------------------
  const every = d.setInterval ?? ((cb, ms) => setInterval(cb, ms));
  every(() => {
    const s = engine.getStats();
    endpoint.emit({
      type: 'hud.tick',
      engine: {
        fps: s.fps,
        frames: s.frames,
        particleCount: s.particleCount,
        computeRevision: s.computeRevision,
        host: d.host.stats(),
        post: {
          ...d.host.post.values(),
          'grade.lut.path': lut.path,
          'grade.lut.error': lut.error,
        },
      },
      stage3: runtime?.snapshot() ?? null,
    });
  }, HUD_MS);

  return { controller, engine, userPasses, stage3: () => runtime };
}
