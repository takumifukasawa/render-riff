/**
 * Standalone @render-riff/vfx example: no Electron, no capture, no compiler. A synthetic depth /
 * mask / confidence / RGB capture (synthetic.ts) feeds the PointCloud lane; the viewer orbits the
 * scene. A tiny host (this file) does what the app's stage-3 view does: Camera uniform buffer,
 * capture textures, colour + depth32float targets, PassRegistry (clear -> prepare -> encode ->
 * submit -> afterSubmit). Sliders are generated from the lane's ParamSet declarations (the same
 * data the stage-5 inspector will use).
 *
 * Run: npm run example -w @render-riff/vfx  (Vite dev server; open it in a WebGPU browser)
 */
import {
  CAMERA_UNIFORM_BYTES,
  clearTargets,
  type CaptureTextures,
  createPassRegistry,
  addPass,
  runPasses,
  afterSubmitPasses,
} from '@render-riff/gpu-pass';
import {
  isScalar,
  type ParamSet,
  paramDecl,
  getParamNormalized,
  getParam,
  setParamNormalized,
  subscribeParams,
} from '@render-riff/params';
import { createVfxLayer, paramsVfxLayer, statsVfxLayer } from '../src';
import { packCameraBlock, syntheticCapture, viewerCamera } from './synthetic';

const hud = document.getElementById('hud')!;
const controls = document.getElementById('controls')!;

function sliders(set: ParamSet, ids: string[]): void {
  for (const id of ids) {
    const d = paramDecl(set, id);
    if (!isScalar(d)) continue;
    const label = document.createElement('label');
    label.textContent = d.label;
    const input = document.createElement('input');
    input.type = 'range';
    input.min = '0';
    input.max = '1';
    input.step = '0.001';
    input.value = String(getParamNormalized(set, id));
    const value = document.createElement('span');
    const show = () => (value.textContent = String(getParam(set, id)));
    input.oninput = () => setParamNormalized(set, id, Number(input.value));
    subscribeParams(set, (c) => c.id === id && show());
    show();
    controls.append(label, input, value);
  }
}

async function main(): Promise<void> {
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) throw new Error('WebGPU unavailable');
  const device = await adapter.requestDevice({
    requiredFeatures: adapter.features.has('timestamp-query') ? ['timestamp-query'] : [],
  });
  const canvas = document.getElementById('c') as HTMLCanvasElement;
  const context = canvas.getContext('webgpu')!;
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });

  const cap = syntheticCapture();
  const tex = (f: GPUTextureFormat, data: ArrayBufferView<ArrayBuffer>, bpp: number) => {
    const t = device.createTexture({
      size: [cap.width, cap.height],
      format: f,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture({ texture: t }, data, { bytesPerRow: cap.width * bpp }, [
      cap.width,
      cap.height,
    ]);
    return t.createView();
  };
  const capture: CaptureTextures = {
    rgb: tex('rgba8unorm', cap.rgb, 4),
    depth: tex('r32float', cap.depth, 4),
    mask: tex('r8unorm', cap.mask, 1),
    confidence: tex('r8unorm', cap.confidence, 1),
    hasRgb: true,
    hasDepth: true,
    frameId: 0,
    version: 1,
  };
  const cameraBuffer = device.createBuffer({
    size: CAMERA_UNIFORM_BYTES,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });

  const layer = createVfxLayer({
    config: {
      version: 2,
      lanes: [{ effect: 'pointcloud', params: { spawn: { includeNonHuman: true } } }],
    },
    initialThrottle: [1],
  });
  const lane = paramsVfxLayer(layer, 'pointcloud');
  sliders(lane, [
    'throttle',
    'size.size',
    'spawn.minConfidence',
    'spawn.includeHuman',
    'spawn.includeNonHuman',
    'life.max',
  ]);
  const passes = createPassRegistry();
  addPass(passes, layer);

  let depthTex: GPUTexture | null = null;
  let last: number | null = null;
  let frameIndex = 0;
  const t0 = performance.now();
  const frame = (now: number) => {
    const w = Math.max(1, Math.floor(canvas.clientWidth * devicePixelRatio));
    const h = Math.max(1, Math.floor(canvas.clientHeight * devicePixelRatio));
    if (canvas.width !== w || canvas.height !== h || !depthTex) {
      canvas.width = w;
      canvas.height = h;
      depthTex?.destroy();
      depthTex = device.createTexture({
        size: [w, h],
        format: 'depth32float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
    }
    const time = (now - t0) / 1000;
    const dt = last === null ? 0 : (now - last) / 1000;
    last = now;
    // a "capture refresh" every 2 frames re-bursts the point cloud (like a 30 Hz phone)
    if (frameIndex % 2 === 0) capture.frameId = (capture.frameId ?? 0) + 1;
    const { view, proj } = viewerCamera(time, w / h);
    device.queue.writeBuffer(cameraBuffer, 0, packCameraBlock(view, proj, cap.invProj, w, h));
    const targets = {
      color: context.getCurrentTexture().createView(),
      colorFormat: format,
      depth: depthTex.createView(),
      depthFormat: 'depth32float' as GPUTextureFormat,
      width: w,
      height: h,
    };
    const enc = device.createCommandEncoder();
    clearTargets(enc, targets);
    runPasses(passes, enc, targets, {
      device,
      cam: { hasCapture: true },
      cameraBuffer,
      capture,
      colorFormat: format,
      depthFormat: 'depth32float',
      time,
      dt,
      frameIndex: frameIndex++,
    });
    device.queue.submit([enc.finish()]);
    afterSubmitPasses(passes);
    const s = statsVfxLayer(layer)[0]!;
    hud.textContent = `${s.name} · throttle ${s.throttle.toFixed(2)} · ${s.sleeping ? 'asleep' : 'awake'} · alive ${s.alive ?? '-'}/${s.capacity} · ${s.timing} ${s.ms?.toFixed(3) ?? '-'} ms`;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  Object.assign(window, { vfxExample: { layer, lane } });
}

main().catch((e: unknown) => {
  hud.textContent = `error: ${e instanceof Error ? e.message : String(e)}`;
  console.error(e);
});
