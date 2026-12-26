/**
 * F6-6: the web player's boot (`bootPlayer`). Reads the exported folder relative to the page,
 * checks WebGPU against what the export needs, waits for a click (audio may only start after a
 * user gesture), then starts the output side (`startEngineService`, as `host/output-boot.ts` does
 * in the app) with the web parts (web-parts.ts), the shader table as its compiler
 * (shader-compiler.ts), the stage-3 view open and the GPU device acquired here (no stage-1
 * canvas), and drives it as the editor over an in-process port (editor-port.ts). Every row of the
 * plan's "失敗時の動き" table ends in a visible text (failures.ts, status-view.ts).
 */
import { getAppHost } from '../../desktop/src/renderer/src/host/app-host';
import { getEngine } from '../../desktop/src/renderer/src/engine';
import {
  startEngineService,
  type EngineService,
} from '../../desktop/src/renderer/src/host/engine-service';
import {
  acquireDeviceRenderHost,
  onDeviceLostRenderHost,
  onDeviceRestoredRenderHost,
  onRecoveryFailedRenderHost,
  onUncapturedErrorRenderHost,
} from '../../desktop/src/renderer/src/host/render-host';
import {
  attachOutputSurfaces,
  getOutputSurfaces,
} from '../../desktop/src/renderer/src/host/surfaces';
import {
  createEngineClient,
  createEngineEndpoint,
  createInProcessPorts,
} from '../../desktop/src/renderer/src/host/transport';
import { applyAppliedFunctions } from './applied-functions';
import { playerCanvasLayout } from './display';
import { createPlayerEditor, type PlayerEditor } from './editor-port';
import type { FetchLike } from './export-folder';
import { probeGpu, type GpuLike } from './failures';
import { wirePlayerFailures } from './failure-wiring';
import { folderTextures } from './folder-images';
import { waitFirstCompile } from './first-compile';
import { loadExport, loadManifest, type LoadFailure } from './load-export';
import { showNoWebGpu } from './no-webgpu';
import { createTableCompiler, type TableCompiler } from './shader-compiler';
import { addFullscreenToggle, showStartScreen } from './start-screen';
import { createStatusView, type StatusView } from './status-view';
import { createWebParts } from './web-parts';
import type { SketchApi } from '../../desktop/src/shared/preload-api';

/** How long play waits for the applied functions (F6-13, PL1) before it starts anyway. */
const APPLY_WAIT_MS = 5000;

export type BootPlayerOptions = {
  root: HTMLElement;
  /** The exported folder, relative to the page (ends with `/`). Default `./`. */
  base?: string;
  fetch?: FetchLike;
  gpu?: GpuLike;
  /** Dev only (apps/player/vite.config.ts record mode): another compiler in front of the table. */
  compiler?: (table: TableCompiler) => TableCompiler;
  /** Dev only (record mode): wraps the folder's sketch reader. */
  sketch?: (s: SketchApi) => SketchApi;
};

export type PlayerBoot = {
  view: StatusView;
  /** Set once the start click started the output side. */
  started: Promise<{ service: EngineService; editor: PlayerEditor } | null>;
};

export async function bootPlayer(o: BootPlayerOptions): Promise<PlayerBoot> {
  const base = o.base ?? './';
  const f: FetchLike = o.fetch ?? ((u) => fetch(u));
  const view = createStatusView(o.root);
  const stop = (error: LoadFailure): PlayerBoot => {
    if ('failure' in error) view.fail(error.failure);
    else view.fatal(error.text);
    return { view, started: Promise.resolve(null) };
  };
  const m = await loadManifest(base, f);
  if (!m.ok) return stop(m.error);
  const gpu = await probeGpu(o.gpu ?? (navigator.gpu as GpuLike | undefined), m.manifest.limits);
  if (!gpu.ok) {
    const fl = gpu.failure;
    if (fl.kind === 'no-webgpu' || fl.kind === 'no-adapter' || fl.kind === 'limits')
      showNoWebGpu(view, fl, { name: m.manifest.fallback, base, root: o.root });
    else view.fail(fl);
    return { view, started: Promise.resolve(null) };
  }
  const loaded = await loadExport(
    base,
    m.manifest,
    f,
    o.compiler ? { compiler: o.compiler(createTableCompiler({}, () => {})) } : {},
  );
  if (!loaded.ok) return stop(loaded.error);
  const ex = loaded.loaded;
  const started = new Promise<{ service: EngineService; editor: PlayerEditor }>((resolve) =>
    showStartScreen(o.root, ex.manifest.scene, () => {
      const { loaded: ready, ...running } = start();
      resolve(running);
      return ready;
    }),
  );
  function start() {
    const canvas = o.root.ownerDocument.createElement('canvas');
    canvas.className = 'rr-player-canvas';
    o.root.prepend(canvas);
    const win = o.root.ownerDocument.defaultView ?? window;
    const layout = () => {
      const l = playerCanvasLayout(
        { width: win.innerWidth, height: win.innerHeight },
        win.devicePixelRatio,
        ex.manifest.resolution,
      );
      Object.assign(canvas.style, {
        position: 'absolute',
        left: `${l.left}px`,
        top: `${l.top}px`,
        width: `${l.width}px`,
        height: `${l.height}px`,
        transformOrigin: '0 0',
        transform: l.scale === 1 ? '' : `scale(${l.scale})`,
      });
    };
    layout();
    win.addEventListener('resize', layout);
    addFullscreenToggle(o.root, o.root);

    const parts = createWebParts(base, ex.manifest, f);
    const sketch = o.sketch ? o.sketch(parts.sketch) : parts.sketch;
    const load = sketch.load;
    // a function file (asked for with its default text) must be in the export (F6-2 writes the
    // default body); a file asked for without one is optional (the output has its own fallback,
    // e.g. a built-in effect's `vfx/<name>.vfx.json`): console only
    sketch.load = (name, file, fallback) =>
      load(name, file, fallback).catch((e: unknown) => {
        if (fallback !== undefined)
          view.line(`Could not read ${(e as { path?: string }).path ?? `${name}/${file ?? ''}`}`);
        throw e;
      });
    const table = createTableCompiler(ex.table, (x) => view.fail({ kind: 'shader-missing', ...x }));
    if (ex.freeEffect && 'problem' in ex.freeEffect)
      view.line(`Free particles play the built-in effect: ${ex.freeEffect.problem}`);
    const host = getAppHost();
    const endpoint = createEngineEndpoint();
    const [editorPort, engineSide] = createInProcessPorts();
    const service = startEngineService({
      endpoint,
      host,
      engine: getEngine(),
      surfaces: getOutputSurfaces(),
      compiler: o.compiler ? o.compiler(table) : table,
      sketch,
      scripts: parts.scripts,
      outputAudio: parts.outputAudio,
      textures: folderTextures(ex.images),
      audioUrl: parts.audioUrl,
      scriptUrl: parts.scriptUrl,
      stage3Open: true,
      ...(ex.freeEffect && 'def' in ex.freeEffect ? { freeEffect: ex.freeEffect } : {}),
      // no stage-1 canvas here: the service acquires the GPU device (F6-0, F6-4)
      acquireDevice: true,
    });
    endpoint.connect(engineSide);
    attachOutputSurfaces(getOutputSurfaces(), 'stage3', canvas);

    const client = createEngineClient(editorPort);
    wirePlayerFailures(
      {
        on: client.on,
        onGpuError: (cb) => void onUncapturedErrorRenderHost(host, cb),
        // the service asked for the same (shared) promise: requestDevice may still fail after
        // the adapter probe
        device: acquireDeviceRenderHost(host),
        noDevice: (f) => showNoWebGpu(view, f, { name: ex.manifest.fallback, base, root: o.root }),
        onDeviceLost: (cb) => void onDeviceLostRenderHost(host, cb),
        // after every client restored itself (a handler that throws starts another attempt)
        onDeviceRestored: (cb) =>
          void onDeviceRestoredRenderHost(host, cb, Number.MAX_SAFE_INTEGER),
        onRecoveryFailed: (cb) => void onRecoveryFailedRenderHost(host, cb),
      },
      view,
    );
    const editor = createPlayerEditor({
      client,
      name: ex.manifest.scene,
      scene: ex.scene,
      timelines: ex.timelines,
      resolution: ex.manifest.resolution,
    });
    editor.start();
    // F6-13, PL1: the project's acceleration, grade and full pass before play (as the app's restore
    // applies them), bounded so a stuck apply never keeps the scene from playing
    const applied = Promise.race([
      applyAppliedFunctions({
        table: ex.table,
        functionFiles: ex.manifest.functionFiles,
        sketch,
        apply: (id, text) => client.request('function.apply', { id, text }),
        onFailed: (id, message) => view.fail({ kind: 'diagnostics', id, message }),
      }),
      new Promise((ok) => setTimeout(ok, APPLY_WAIT_MS)),
    ]);
    // M2e: the start screen covers the picture until the scene's shaders are there; then play
    const firstCompile = waitFirstCompile({
      ready: () => client.request('export.ready', {}),
      device: acquireDeviceRenderHost(host),
    });
    const loaded = Promise.all([applied, firstCompile]).then(async () => {
      editor.play();
      // the pipelines swap in at a frame boundary
      for (let i = 0; i < 2; i++) await new Promise((ok) => win.requestAnimationFrame(ok));
    });
    return { service, editor, loaded };
  }
  return { view, started };
}
