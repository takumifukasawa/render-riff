// F6-0 spike (throwaway; deleted when F6-5 lands): boot the output side with no preload /
// window.api and play the default scene as the editor would (sceneDoc.snapshot + play.set over
// an in-process port). Logs every compile / sketch request with the time since boot, and exposes
// `window.__spike` for the Playwright runner (apps/player-spike/run.mjs).
import {
  defaultScene,
  emptyScene,
  presetEntity,
  validateScene,
  type Scene,
} from '@render-riff/scene';
import { appSceneRegistry } from '../../desktop/src/renderer/src/scene/app-registry';
import type { CompileRequest, CompileResponse } from '@shared/compiler-protocol';
import type { SketchApi } from '@shared/preload-api';
import { getAppHost } from '../../desktop/src/renderer/src/host/app-host';
import { getEngine } from '../../desktop/src/renderer/src/engine';
import { acquireDeviceRenderHost } from '../../desktop/src/renderer/src/host/render-host';
import { startEngineService } from '../../desktop/src/renderer/src/host/engine-service';
import {
  attachOutputSurfaces,
  getOutputSurfaces,
} from '../../desktop/src/renderer/src/host/surfaces';
import {
  createEngineClient,
  createEngineEndpoint,
  createInProcessPorts,
} from '../../desktop/src/renderer/src/host/transport';

type LogEntry = { t: number; kind: string; detail: string };
const t0 = performance.now();
const log: LogEntry[] = [];
const out = document.getElementById('log');
function note(kind: string, detail: string): void {
  const e = { t: Math.round(performance.now() - t0), kind, detail };
  log.push(e);
  if (out) out.textContent += `${e.t}ms ${kind} ${detail}\n`;
}

const compiler = {
  async compile(req: CompileRequest): Promise<CompileResponse> {
    note('compile', `${req.fragmentId} sketch=${req.sketchPath} len=${req.code.length}`);
    const r = await fetch('/__spike/compile', {
      method: 'POST',
      body: JSON.stringify({ fragmentId: req.fragmentId, code: req.code }),
    });
    const m = (await r.json()) as
      | { type: 'result'; result: CompileResponse['result']; wasmLoads: number }
      | { type: 'error'; message: string };
    const base = { sketchPath: req.sketchPath, fragmentId: req.fragmentId, revision: req.revision };
    const timing = { convertMs: 0, utilityRoundTripMs: 0, ipcRoundTripMs: 0 };
    if (m.type === 'error')
      return { ...base, result: null, hostError: m.message, timing, wasmLoads: 1 };
    return { ...base, result: m.result, hostError: null, timing, wasmLoads: m.wasmLoads };
  },
  async restart(): Promise<void> {},
};

const sketch: SketchApi = {
  async load(name, file, fallback) {
    note(
      'sketch.load',
      `${name}/${file ?? 'acceleration.glsl'} fallback=${fallback !== undefined}`,
    );
    return fallback ?? '';
  },
  async functionFiles() {
    return {};
  },
  async save() {},
  onExternalChange: () => () => {},
};

const scene: Scene = defaultScene();
const endpoint = createEngineEndpoint();
const [editorPort, engineSide] = createInProcessPorts();
const editor = createEngineClient(editorPort);
const service = startEngineService({
  endpoint,
  host: getAppHost(),
  engine: getEngine(),
  surfaces: getOutputSurfaces(),
  compiler,
  sketch,
  stage3Open: true,
});
endpoint.connect(engineSide);
const canvas = document.getElementById('c') as HTMLCanvasElement;
attachOutputSurfaces(getOutputSurfaces(), 'stage3', canvas);
// coupling found: in the app the stage-1 canvas (React EngineCanvas -> Engine start) acquires the
// device; with only the stage-3 surface nobody does and the host loop never starts
void acquireDeviceRenderHost(getAppHost()).then(() => note('boot', 'device acquired'));

let seq = 1;
{
  const v = validateScene(scene, appSceneRegistry);
  note('validate', v.ok ? 'ok' : JSON.stringify(v).slice(0, 400));
}
const snapshot = () =>
  editor.send({
    type: 'sceneDoc.snapshot',
    name: 'default',
    seq,
    scene,
    runtime: emptyScene(),
    timelines: [],
  });
editor.on('sceneDoc.resync', () => {
  note('event', 'sceneDoc.resync');
  snapshot();
});
editor.on('play.request', (e) => {
  note('event', `play.request ${JSON.stringify(e.action)}`);
  editor.send({ type: 'play.set', playing: true, restart: true });
});
editor.on('engine.status', (e) =>
  note('event', `engine.status ${JSON.stringify(e).slice(0, 160)}`),
);
editor.on('function.diagnostics', (e) =>
  note('event', `function.diagnostics ${JSON.stringify(e).slice(0, 200)}`),
);
let ticks = 0;
editor.on('hud.tick', (e) => {
  if (ticks++ % 8 === 0)
    note('hud', JSON.stringify({ host: e.engine?.host?.ticks, stage3: e.stage3 }).slice(0, 700));
});
window.addEventListener('unhandledrejection', (e) =>
  note('reject', String(e.reason?.stack ?? e.reason).slice(0, 400)),
);
snapshot();
editor.send({ type: 'play.set', playing: true, restart: true });
note('boot', 'snapshot + play.set sent');

/** Hand-driven scene edits for question (3): replace the scene and send a new snapshot. */
function setScene(next: Scene): void {
  seq += 1;
  editor.send({
    type: 'sceneDoc.snapshot',
    name: 'default',
    seq,
    scene: next,
    runtime: emptyScene(),
    timelines: [],
  });
  note('boot', `snapshot seq=${seq}`);
}

/** Question (3): the default scene + one DISABLED sdf actor whose map file is `spike-blob`. */
function withDisabledSdf(): Scene {
  const next = structuredClone(scene);
  const preset = appSceneRegistry.presets.find((p) => p.component === 'sdf');
  if (!preset) throw new Error('no sdf preset');
  const e = presetEntity(appSceneRegistry, preset, 'spikeSdf', 'Spike SDF', null);
  const c = e.components.find((x) => x.type === 'sdf');
  if (c) c.data = { ...c.data, map: 'spike-blob.glsl', enabled: false };
  next.entities.push(e);
  const v = validateScene(next, appSceneRegistry);
  note('validate', v.ok ? 'sdf scene ok' : JSON.stringify(v).slice(0, 300));
  return next;
}

Object.assign(window, {
  __spike: {
    log,
    scene: () => service.scene,
    playing: () => service.playing(),
    setScene,
    withDisabledSdf,
    defaultScene: () => scene,
    note,
  },
});
