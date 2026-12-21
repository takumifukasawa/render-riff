/**
 * GV01 (decision 0020 + addendum 2026-12-05): the Game view tab's preview render. When the editor
 * picks a Game view size whose aspect differs from the output's (Free Aspect, 16:9, 1920x1080 ...)
 * and the tab is visible, the Main Camera is rendered a second time, as a third view of the host's
 * render graph (`game-tab`), into an off-screen canvas at that size (host/game-tab-output.ts owns
 * the canvas and streams its frames to the editor). The real output (window, projector) keeps its
 * own size and frame: this view never touches the game view's canvas or its camera inputs.
 *
 * Modelled on the Scene view (scene-view.ts): the same `{ scene: true }` draw passes, simulation
 * once per frame in the game view, and a first pass (`game-tab-camera`, right after
 * `stage3-clear`, this view only) that copies this view's packed camera over the game view's
 * Camera buffer inside the frame encoder. The camera = the Main Camera's frame of this frame with
 * its projection and capture fit redone for the preview's aspect (vertical field of view kept,
 * as in Unity's Game view). No editor helpers (the helper / mode passes are Scene view only).
 * Closed (no surface) = removed from the graph, nothing rendered.
 *
 * Plain data + functions (no class).
 */
import type { GraphPass } from '@render-riff/render-graph';
import type { Stage3Inputs } from '@render-riff/render-graph/standard';
import {
  canvasTargetSize,
  canvasTargetTexture,
  createCanvasTarget,
  releaseCanvasTarget,
  type CanvasTarget,
} from '../../host/canvas-target';
import type { HostView, RenderHost } from '../../host/render-host';
import {
  addPassRenderHost,
  addViewRenderHost,
  deviceRenderHost,
  dynResScaleRenderHost,
  fitViewResolutionRenderHost,
} from '../../host/render-host';
import { activeRectOf } from '@render-riff/render-graph';
import type { Size } from '../../host/render-resolution';
import type { CameraFrame } from '../camera/camera-rig';
import type { Fit } from '../camera/projection';
import { multiply } from '../camera/mat4';
import { CAMERA_UNIFORM_BYTES, packCamera } from '../camera/uniforms';

export const GAME_TAB_VIEW = 'game-tab';
export const GAME_TAB_CAMERA_PASS = 'game-tab-camera';

/** What the editor asked the preview to render (protocol `gameTab.preview`). */
export type GameTabRender = {
  width: number;
  height: number;
  /** true = exactly this size (a fixed resolution, Free Aspect); false = this aspect in the preset. */
  exact: boolean;
};

/** The off-screen surface the preview renders into (host/game-tab-output.ts). */
export type GameTabSurface = {
  canvas: HTMLCanvasElement;
  /** Read every frame. */
  render: () => GameTabRender;
  /** After the submit of each frame this view rendered (the canvas holds it). */
  onFrame: () => void;
};

/**
 * The Main Camera's frame re-done for `width` x `height`: the horizontal scale of the projection
 * follows the new aspect (vertical fov and any off-axis shift kept), the capture fit is the one
 * for the new aspect (`fit`, from the rig; absent = kept).
 */
export function reaspectCameraFrame(
  game: CameraFrame,
  width: number,
  height: number,
  fit?: Fit,
): CameraFrame {
  const was =
    game.outputWidth > 0 && game.outputHeight > 0 ? game.outputWidth / game.outputHeight : 1;
  const now = width > 0 && height > 0 ? width / height : 1;
  const proj = game.proj.slice() as typeof game.proj;
  proj[0] = proj[0]! * (was / now);
  return {
    ...game,
    proj,
    viewProj: multiply(proj, game.view),
    fit: fit ?? game.fit,
    outputWidth: width,
    outputHeight: height,
  };
}

/**
 * T419c (dynamic resolution): the frame a view at `activeScale` draws with. The passes draw into
 * the origin-anchored active rect of the render targets (viewport), so only the output size the
 * shaders map pixels with (Camera `nearFarSize.zw`, `Frame.resolution`) becomes the active size;
 * the projection is kept (same picture, fewer pixels). Full scale = the frame itself.
 */
export function activeCameraFrame(cam: CameraFrame, activeScale: number): CameraFrame {
  const a = activeRectOf({ width: cam.outputWidth, height: cam.outputHeight }, activeScale);
  if (a.width === cam.outputWidth && a.height === cam.outputHeight) return cam;
  return { ...cam, outputWidth: a.width, outputHeight: a.height };
}

/** The render size of a preview: exact (clamped to the device) or its aspect fitted into the preset. */
export function gameTabRenderSize(host: RenderHost, r: GameTabRender, max = 8192): Size {
  const clamp = (v: number) => Math.max(1, Math.min(max, Math.round(v)));
  if (r.exact) return { width: clamp(r.width), height: clamp(r.height) };
  const fit = fitViewResolutionRenderHost(host, { width: r.width, height: r.height }, 1);
  return { width: clamp(fit.render.width), height: clamp(fit.render.height) };
}

export type GameTabViewDeps = {
  host: RenderHost;
  surface: GameTabSurface;
  /** The game view's inputs this frame; null = the game view does not render (nor does this). */
  game(): Stage3Inputs<CameraFrame> | null;
  /** The capture fit for an output of this size (the rig's); absent = the game frame's. */
  fit?: (width: number, height: number) => Fit;
};

export type GameTabView = {
  setSurface(surface: GameTabSurface): void;
  /** Render size of the last rendered frame. */
  renderSize(): Size;
  lastCam(): CameraFrame | null;
  dispose(): void;
};

export function createGameTabView(d: GameTabViewDeps): GameTabView {
  let size: Size = { width: 1, height: 1 };
  const s = {
    surface: d.surface,
    target: createCanvasTarget(d.surface.canvas, () => size) as CanvasTarget | null,
    gpu: null as { device: GPUDevice; buf: GPUBuffer } | null,
    inputs: null as Stage3Inputs<CameraFrame> | null,
    copy: null as { src: GPUBuffer; dst: GPUBuffer } | null,
    cam: null as CameraFrame | null,
    data: new Float32Array(CAMERA_UNIFORM_BYTES / 4),
    disposed: false,
  };

  const releaseGpu = () => {
    const g = s.gpu;
    s.gpu = null;
    s.inputs = null;
    s.copy = null;
    g?.buf.destroy();
  };

  const ensureGpu = () => {
    const device = deviceRenderHost(d.host);
    if (s.gpu && s.gpu.device === device) return s.gpu;
    releaseGpu();
    if (!device) return null;
    const buf = device.createBuffer({
      label: 'game tab camera',
      size: CAMERA_UNIFORM_BYTES,
      usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    s.gpu = { device, buf };
    return s.gpu;
  };

  const output = (): GPUTexture | null => {
    if (s.disposed) return null;
    const game = d.game();
    const g = game ? ensureGpu() : null;
    const max = g?.device.limits?.maxTextureDimension2D ?? 8192;
    size = gameTabRenderSize(d.host, s.surface.render(), max);
    const texture = g && s.target ? canvasTargetTexture(s.target, d.host) : null;
    if (!game || !g || !texture) {
      s.inputs = null;
      s.copy = null;
      return null;
    }
    const { width, height } = size;
    const full = reaspectCameraFrame(game.cam, width, height, d.fit?.(width, height));
    // T419c: the passes draw with the active output size; lastCam() keeps the full frame
    const cam = activeCameraFrame(full, dynResScaleRenderHost(d.host, GAME_TAB_VIEW));
    packCamera(cam, s.data);
    g.device.queue.writeBuffer(g.buf, 0, s.data);
    s.cam = full;
    s.inputs = { cam, cameraBuffer: game.cameraBuffer, capture: game.capture };
    s.copy = { src: g.buf, dst: game.cameraBuffer };
    return texture;
  };

  const hostView: HostView = {
    name: GAME_TAB_VIEW,
    dynamicResolution: true,
    canvasSize: () => (s.target ? canvasTargetSize(s.target) : { width: 1, height: 1 }),
    output,
    // the base resolution = the render size (exact or fitted above), scale 1
    resolution: () => ({ ...size }),
    camera: () => s.inputs,
    afterSubmit: () => s.surface.onFrame(),
  };

  const copyPass: GraphPass = {
    name: GAME_TAB_CAMERA_PASS,
    queue: 'opaque',
    views: [GAME_TAB_VIEW],
    encode(encoder) {
      const c = s.copy;
      if (c) encoder.copyBufferToBuffer(c.src, 0, c.dst, 0, CAMERA_UNIFORM_BYTES);
    },
  };
  const removePass = addPassRenderHost(d.host, copyPass, { after: 'stage3-clear' });
  const removeView = addViewRenderHost(d.host, hostView);

  return {
    setSurface: (next) => {
      if (s.disposed || next === s.surface) return;
      s.surface = next;
      if (s.target?.canvas !== next.canvas) {
        if (s.target) releaseCanvasTarget(s.target);
        s.target = createCanvasTarget(next.canvas, () => size);
      }
    },
    renderSize: () => ({ ...size }),
    lastCam: () => s.cam,
    dispose: () => {
      if (s.disposed) return;
      s.disposed = true;
      removeView();
      removePass();
      if (s.target) releaseCanvasTarget(s.target);
      s.target = null;
      releaseGpu();
    },
  };
}
