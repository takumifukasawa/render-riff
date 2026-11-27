/**
 * The scene view (T421, decision 0011 #4): a second view of the host's render graph, drawn with
 * the same passes as the game view into a monitor window's canvas, from its own free camera, at
 * a lower resolution (scale, default 0.5) and rate (divisor, default 2 = every other rendered
 * frame, TimeSkipper style in the host). Simulation runs once per frame in the graph compute
 * nodes (T406) with the game camera; only the game view prepares the stage-3 passes, and the
 * scene view only draws (VFX lanes' `drawTransparent`, free particles, field debug, cube,
 * background, overlays: `passes.add(p, { scene: true })` in stage3-view.ts). Closed = removed
 * from the graph (not executed, targets released).
 *
 * Camera: the stage-3 passes bind the game view's Camera uniform buffer in `prepare` (bind
 * groups cached), so the scene view does not rebind; its first pass (`scene-camera`, opaque,
 * right after `stage3-clear`, scene view only) copies the scene camera's packed block over the
 * game buffer inside the one frame encoder. GPU order inside the submit: game passes read the
 * game camera -> copy -> scene passes read the scene camera; the next frame's `writeBuffer`
 * (queued before the next submit) restores the game camera.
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
} from '../../host/canvas-target';
import { HOST_QUEUES } from '../../host/host-graph';
import type { HostView, RenderHost } from '../../host/render-host';
import {
  deviceRenderHost,
  viewRenderSizeRenderHost,
  addPassRenderHost,
  addViewRenderHost,
} from '../../host/render-host';
import type { Stage3Input } from '../../host/protocol';
import type { Size } from '../../host/render-resolution';
import type { CameraFrame } from '../camera/camera-rig';
import {
  FREE_FOV_DEG,
  FreeCamera,
  type FreeCameraState,
  cameraToWorldFreeCamera,
  projectionFreeCamera,
  createFreeCamera,
  frameFromFreeCamera,
} from '../camera/free-camera';
import { invert, multiply, type Mat4 } from '../camera/mat4';
import { CAMERA_UNIFORM_BYTES, packCamera } from '../camera/uniforms';
import { applyFreeCameraInput } from './input';
import {
  DEFAULT_SCENE_SETTINGS,
  mergeSceneSettings,
  type SceneViewSettings,
} from '../../host/scene-settings';

export {
  DEFAULT_SCENE_SETTINGS,
  mergeSceneSettings,
  SCENE_DIVISORS,
  SCENE_SCALES,
  type SceneViewSettings,
} from '../../host/scene-settings';

export const SCENE_VIEW = 'scene';
/** Scene view only: copies the scene camera block over the game view's Camera buffer. */
export const SCENE_CAMERA_PASS = 'scene-camera';
/** The queue the post toggle drops (bloom / tonemap / grade once they exist). */
export const POST_QUEUE = 'post';

/** Queues of the scene view: all, or all but `post` when post is off. */
export function sceneQueues(post: boolean): readonly string[] | undefined {
  return post ? undefined : HOST_QUEUES.filter((q) => q !== POST_QUEUE);
}

/** Before any capture: a wide view from the other side than the free camera's default. */
export function defaultSceneCameraState(): FreeCameraState {
  return { target: [0, 0, 0], yaw: -0.9, pitch: 0.75, distance: 6, fovYDeg: FREE_FOV_DEG };
}

/**
 * The scene camera's CameraFrame: the free camera's view / projection at the scene render
 * size, fully third person (no real-world background), with the game frame's capture fields
 * (pose, inverse projection, fit, uv transform) so the overlays and points read the same capture.
 */
export function sceneCameraFrame(
  free: FreeCamera,
  game: CameraFrame,
  width: number,
  height: number,
): CameraFrame {
  const aspect = width > 0 && height > 0 ? width / height : 1;
  const c2w: Mat4 = cameraToWorldFreeCamera(free);
  const proj = projectionFreeCamera(free, aspect, game.near, game.far);
  const view = invert(c2w);
  return {
    ...game,
    mode: 'free',
    view,
    proj,
    viewProj: multiply(proj, view),
    invView: c2w,
    outputWidth: width,
    outputHeight: height,
    firstPersonWeight: 0,
  };
}

export interface SceneViewDeps {
  host: RenderHost;
  /** The monitor window's canvas (configured on the host device on the first frame). */
  canvas: HTMLCanvasElement;
  /** The game view's inputs this frame; null = the game view does not render (nor does this). */
  game(): Stage3Inputs<CameraFrame> | null;
  /** Latest capture pose: frames the camera on the first frame that has one, and on F. */
  capturePose(): Mat4 | null;
  settings?: Partial<SceneViewSettings>;
}

export interface SceneView {
  readonly free: FreeCamera;
  settings(): SceneViewSettings;
  setSettings(patch: Partial<SceneViewSettings>): SceneViewSettings;
  /** Camera input from the scene monitor (protocol `scene.input`). */
  input(i: Stage3Input): void;
  /** Render size of the last rendered frame. */
  renderSize(): Size;
  /** Camera of the last rendered frame (test hooks). */
  lastCam(): CameraFrame | null;
  dispose(): void;
}

interface SceneGpu {
  device: GPUDevice;
  buf: GPUBuffer;
}

export function createSceneView(d: SceneViewDeps): SceneView {
  const s = {
    settings: mergeSceneSettings({ ...DEFAULT_SCENE_SETTINGS }, d.settings ?? {}),
    gpu: null as SceneGpu | null,
    inputs: null as Stage3Inputs<CameraFrame> | null,
    copy: null as { src: GPUBuffer; dst: GPUBuffer } | null,
    size: { width: 1, height: 1 } as Size,
    cam: null as CameraFrame | null,
    framed: false,
    data: new Float32Array(CAMERA_UNIFORM_BYTES / 4),
    disposed: false,
    target: createCanvasTarget(d.canvas),
  };
  const free = createFreeCamera(defaultSceneCameraState());

  const frame = (): boolean => {
    const pose = d.capturePose();
    if (!pose) return false;
    frameFromFreeCamera(free, pose, 4);
    return true;
  };

  const ensureGpu = (): SceneGpu | null => {
    const device = deviceRenderHost(d.host);
    if (s.gpu && s.gpu.device === device) return s.gpu;
    releaseGpu();
    if (!device) return null;
    const buf = device.createBuffer({
      label: 'scene camera',
      size: CAMERA_UNIFORM_BYTES,
      usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    s.gpu = { device, buf };
    return s.gpu;
  };

  const releaseGpu = () => {
    const g = s.gpu;
    s.gpu = null;
    s.inputs = null;
    s.copy = null;
    releaseCanvasTarget(s.target);
    g?.buf.destroy();
  };

  /**
   * Called by the host only on frames this view renders (after the clients' frame, so the game
   * inputs are this frame's): sets up this frame's camera, then hands out the canvas texture.
   */
  const output = (): GPUTexture | null => {
    if (s.disposed) return null;
    const game = d.game();
    const g = game ? ensureGpu() : null;
    const texture = g ? canvasTargetTexture(s.target, d.host) : null;
    if (!game || !g || !texture) {
      s.inputs = null;
      s.copy = null;
      return null;
    }
    const size = viewRenderSizeRenderHost(d.host, canvasTargetSize(s.target), s.settings.scale);
    if (!s.framed) s.framed = frame();
    const cam = sceneCameraFrame(free, game.cam, size.width, size.height);
    packCamera(cam, s.data);
    g.device.queue.writeBuffer(g.buf, 0, s.data);
    s.size = size;
    s.cam = cam;
    s.inputs = { cam, cameraBuffer: game.cameraBuffer, capture: game.capture };
    s.copy = { src: g.buf, dst: game.cameraBuffer };
    return texture;
  };

  const hostView: HostView = {
    name: SCENE_VIEW,
    canvasSize: () => canvasTargetSize(s.target),
    output,
    camera: () => s.inputs,
    get scale() {
      return s.settings.scale;
    },
    get divisor() {
      return s.settings.divisor;
    },
    get queues() {
      return sceneQueues(s.settings.post);
    },
  };

  const copyPass: GraphPass = {
    name: SCENE_CAMERA_PASS,
    queue: 'opaque',
    views: [SCENE_VIEW],
    encode(encoder) {
      const c = s.copy;
      if (c) encoder.copyBufferToBuffer(c.src, 0, c.dst, 0, CAMERA_UNIFORM_BYTES);
    },
  };
  // Right after the clear: before every stage-3 pass of the scene view.
  const removePass = addPassRenderHost(d.host, copyPass, { after: 'stage3-clear' });
  const removeView = addViewRenderHost(d.host, hostView);

  return {
    free,
    settings: () => ({ ...s.settings }),
    setSettings: (patch) => (s.settings = mergeSceneSettings(s.settings, patch)),
    input: (i) => {
      applyFreeCameraInput(free, i, () => void frame());
    },
    renderSize: () => ({ ...s.size }),
    lastCam: () => s.cam,
    dispose: () => {
      if (s.disposed) return;
      s.disposed = true;
      removeView();
      removePass();
      releaseGpu();
    },
  };
}
