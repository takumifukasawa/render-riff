/**
 * The scene view (T421, decision 0011 #4): a second view of the host's render graph, drawn with
 * the same passes as the game view, from its own free camera, at
 * a lower resolution (scale, default 0.5) and rate (divisor, default 2 = every other rendered
 * frame, TimeSkipper style in the host). Simulation runs once per frame in the graph compute
 * nodes (T406) with the game camera; only the game view prepares the stage-3 passes, and the
 * scene view only draws (VFX lanes' `drawTransparent`, free particles, field debug, cube,
 * background, overlays: `passes.add(p, { scene: true })` in stage3-view.ts). Closed = removed
 * from the graph (not executed, targets released).
 *
 * Surfaces (SC08, decision 0014 Q16): the editor's Scene view tab = an off-screen canvas in the
 * output page at the tab's pixel size, whose frames go to the editor as transferred ImageBitmaps
 * (`tab.onFrame` right after the submit; host/scene-tab-output.ts). SM01 removed the scene monitor
 * window (decision 0018 Q152): the tab is the only surface. The free camera can be
 * handed in so it survives the view being closed and opened again (tab hidden / shown).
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
import type { OverridePatch } from '@render-riff/scene';
import type { EffectiveValues } from '../../host/effective-values';
import type { GraphPass } from '@render-riff/render-graph';
import type { Stage3Inputs } from '@render-riff/render-graph/standard';
import {
  canvasTargetSize,
  canvasTargetTexture,
  createCanvasTarget,
  releaseCanvasTarget,
  type CanvasTarget,
} from '../../host/canvas-target';
import { HOST_QUEUES } from '../../host/host-graph';
import type { HostView, RenderHost } from '../../host/render-host';
import {
  deviceRenderHost,
  fitViewResolutionRenderHost,
  viewRenderSizeRenderHost,
  addPassRenderHost,
  addViewRenderHost,
} from '../../host/render-host';
import type { FramePatch, Stage3Input } from '../../host/protocol';
import type { Size } from '../../host/render-resolution';
import type { SceneFrameCamera, SceneFrameCameraView } from '../../host/scene-tab-stream';
import type { SceneViewParts } from '../../scene-view/scene-view-parts';
import type { CameraFrame } from '../camera/camera-rig';
import type { HelperFrame } from './helper-pass';
import { gizmoMeshOf } from './gizmo-mesh';
import { iconBillboardsOf } from './icon-billboard';
import { linePxPerCss } from './line-renderer';
import {
  FREE_FOV_DEG,
  FreeCamera,
  type FreeCameraState,
  cameraToWorldFreeCamera,
  projectionFreeCamera,
  createFreeCamera,
  frameFromFreeCamera,
  leavePilotFreeCamera,
  pilotPose,
  setPilotFreeCamera,
} from '../camera/free-camera';
import { invert, multiply, type Mat4 } from '../camera/mat4';
import { CAMERA_UNIFORM_BYTES, packCamera } from '../camera/uniforms';
import { applyFreeCameraInput } from './input';
import { viewModePlan, type ViewModePlan } from './view-mode';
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
export { viewModePlan, type ViewModePlan } from './view-mode';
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

const MAX_LOOK_PITCH = (85 * Math.PI) / 180;
const finite3 = (v: unknown): v is [number, number, number] =>
  Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x));

/**
 * G401 Pilot (protocol `scene.input` `look`): the free camera's eye at `eye` looking along
 * `forward` (orbiting the point `distance` m ahead), and / or its fov. Orbit pose: no roll and
 * pitch within +-85 deg (a steeper forward is clamped, the eye stays exact). G402: with `up` too
 * the camera sits in place with the actor's exact orientation (roll kept; see free-camera.ts
 * Pilot mode); `leave` goes back to the orbit pose where the camera looks.
 */
export function lookFreeCamera(
  free: FreeCamera,
  i: {
    eye?: unknown;
    forward?: unknown;
    up?: unknown;
    distance?: unknown;
    fovYDeg?: unknown;
    leave?: unknown;
  },
): void {
  const st = free.state;
  if (typeof i.fovYDeg === 'number' && i.fovYDeg > 1 && i.fovYDeg < 170) st.fovYDeg = i.fovYDeg;
  if (i.leave === true) {
    leavePilotFreeCamera(free);
    return;
  }
  // G402: eye + forward + up = the in-place pose (roll kept)
  if (finite3(i.eye) && finite3(i.forward) && finite3(i.up)) {
    const pose = pilotPose(i.eye, i.forward, i.up);
    if (pose) setPilotFreeCamera(free, pose);
    return;
  }
  if (!finite3(i.eye) || !finite3(i.forward)) return;
  st.pilot = null; // the orbit pose (G401): eye + forward without up
  const f = i.forward;
  const l = Math.hypot(f[0], f[1], f[2]);
  if (!(l > 1e-9)) return;
  const d =
    typeof i.distance === 'number' && Number.isFinite(i.distance) && i.distance > 0.2
      ? i.distance
      : st.distance;
  // eye = target + d * (cos p sin y, sin p, cos p cos y) = target - d * forward
  const pitch = Math.max(-MAX_LOOK_PITCH, Math.min(MAX_LOOK_PITCH, Math.asin(-f[1] / l)));
  const yaw = Math.atan2(-f[0] / l, -f[2] / l);
  const back: [number, number, number] = [
    Math.cos(pitch) * Math.sin(yaw),
    Math.sin(pitch),
    Math.cos(pitch) * Math.cos(yaw),
  ];
  st.yaw = yaw;
  st.pitch = pitch;
  st.distance = d;
  st.target = [i.eye[0] - d * back[0], i.eye[1] - d * back[1], i.eye[2] - d * back[2]];
}

/**
 * SC04: what the editor gets with each frame (view / projection + render size); G401: + the
 * scene's cameras this frame (frustums / icons in the Scene view).
 */
export function sceneFrameCamera(
  cam: CameraFrame,
  cameras?: SceneFrameCameraView[],
  docSeq?: number | null,
  inputSeq?: number | null,
  overrides?: FramePatch | null,
  effective?: EffectiveValues | null,
): SceneFrameCamera {
  const out: SceneFrameCamera = {
    view: Array.from(cam.view),
    proj: Array.from(cam.proj),
    width: cam.outputWidth,
    height: cam.outputHeight,
  };
  if (cameras) out.cameras = cameras;
  if (typeof docSeq === 'number') out.docSeq = docSeq;
  if (typeof inputSeq === 'number') out.inputSeq = inputSeq;
  // SA04b: the override patch; TBR2: a snapshot the script output never mutates (`framePatch`),
  // attached as it is (it was JSON-cloned here on every frame)
  // a FramePatch is read-only data: the editor reads it off the port as a copy
  if (overrides) out.overrides = overrides as OverridePatch;
  // TBR2 (0031 D16): the selection's held fields as rendered, stamped `{director: tick}`
  if (effective) out.effective = effective;
  return out;
}

/** The editor tab's surface (SC08): an off-screen canvas of an explicit pixel size. */
export type SceneTabSurface = {
  canvas: HTMLCanvasElement;
  /**
   * The tab's pixel size, read every frame (the editor's tab size x dpr, clamped). The view
   * renders at this aspect, fitted into the render preset x scale, and the canvas has exactly
   * the render size (the editor scales the bitmap up to the tab with CSS).
   */
  size: () => Size;
  /**
   * After the submit of each frame this view rendered (the canvas holds that frame), with the
   * camera it was rendered with (SC04: sent with the frame, the editor's gizmo hit-tests on it).
   */
  onFrame: (cam: SceneFrameCamera | null) => void;
  /**
   * SV02b: the editor parts of the frame about to be
   * drawn with `cam()` (asked by the helper pass's prepare, before the submit); null: none (no
   * editor state on this link).
   */
  parts?: (cam: () => SceneFrameCamera) => SceneViewParts | null;
  /** SV02b: the picture's size in CSS px as the editor last sent it (null: not known). */
  viewportCss?: () => Size | null;
};

/** Where the scene view draws; set while it is open (null = the caller disposes instead). */
export type SceneSurfaces = {
  tab: SceneTabSurface | null;
};

/** The scene camera kept across scene views (tab hidden / shown keeps where the user looked). */
export type SceneCamera = { free: FreeCamera; framed: boolean };

export function createSceneCamera(): SceneCamera {
  return { free: createFreeCamera(defaultSceneCameraState()), framed: false };
}

/**
 * RF02: after an edit of the scene document or a camera input, the view renders every frame (rate
 * divisor 1) for this long, so a gizmo drag / orbit shows each step on the next frame instead of
 * the next frame of the divisor's cadence (default 2: on a 60 Hz output the picture came every
 * 33 ms while the editor's gizmo overlay moved at once). Idle, the view is back at its divisor.
 */
export const SCENE_BOOST_MS = 400;

export interface SceneViewDeps {
  host: RenderHost;
  surfaces: SceneSurfaces;
  /** Default: a fresh camera (framed from the phone on the first frame with a capture). */
  camera?: SceneCamera;
  /** The game view's inputs this frame; null = the game view does not render (nor does this). */
  game(): Stage3Inputs<CameraFrame> | null;
  /** Latest capture pose: frames the camera on the first frame that has one, and on F. */
  capturePose(): Mat4 | null;
  settings?: Partial<SceneViewSettings>;
  /** G401: the scene's cameras of this frame (sent with each tab frame). */
  cameras?: () => SceneFrameCameraView[];
  /** RF02: the editor's scene batch applied now (sent with each tab frame; null = none yet). */
  docSeq?: () => number | null;
  /** RF02: editor `scene.input` messages handled so far (sent with each tab frame; null = unknown). */
  inputSeq?: () => number | null;
  /**
   * SA04b: the scripts' override patch now (sent with each tab frame; null = none). TBR2: a
   * snapshot never mutated afterwards (it is attached without a copy).
   */
  overrides?: () => FramePatch | null;
  /** TBR2 (0031 D16): the selection's effective values now (sent with each tab frame; null = none). */
  effective?: () => EffectiveValues | null;
  /** Wall clock for the boost (ms; default performance.now; tests pass a fake). */
  now?: () => number;
}

export interface SceneView {
  readonly free: FreeCamera;
  settings(): SceneViewSettings;
  setSettings(patch: Partial<SceneViewSettings>): SceneViewSettings;
  /** Camera input from the scene tab (protocol `scene.input`). */
  input(i: Stage3Input): void;
  /** RF02: render every frame for SCENE_BOOST_MS (the scene document or the camera changed). */
  boost(): void;
  /** RF02: the rate divisor in force now (the setting, or 1 while boosted). */
  divisor(): number;
  /** SC08: the tab surface changed (null = the caller disposes instead). */
  setSurfaces(surfaces: SceneSurfaces): void;
  /** V402: what the View Mode + Show Flags make this view run (cached per settings change). */
  plan(): ViewModePlan;
  /** Render size of the last rendered frame. */
  renderSize(): Size;
  /** Camera of the last rendered frame (test hooks). */
  lastCam(): CameraFrame | null;
  /**
   * SV02b: the editor-only lines of the frame being drawn with `cam` (this view's camera of this
   * frame) and the render px per CSS px of the picture (line widths are CSS px); SV02c / SV02d:
   * + the icons and the transform gizmo.
   */
  helperFrame(cam: CameraFrame): HelperFrame;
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
    data: new Float32Array(CAMERA_UNIFORM_BYTES / 4),
    plan: null as ViewModePlan | null,
    disposed: false,
    surfaces: d.surfaces,
    /** The tab's canvas. */
    target: null as CanvasTarget | null,
    /** Tab only: base resolution (tab aspect fitted into the preset) and render size (x scale). */
    tabResolution: { width: 1, height: 1 } as Size,
    tabRender: { width: 1, height: 1 } as Size,
    /** RF02: boosted (divisor 1) until this `now()`. */
    boostUntil: -Infinity,
  };
  const now = d.now ?? (() => performance.now());
  const boost = () => {
    s.boostUntil = now() + SCENE_BOOST_MS;
  };
  const divisorNow = () => (now() < s.boostUntil ? 1 : s.settings.divisor);
  const camera = d.camera ?? createSceneCamera();
  const free = camera.free;

  const setTargets = (next: SceneSurfaces) => {
    s.surfaces = next;
    const main = next.tab?.canvas ?? null;
    if (s.target?.canvas !== main) {
      if (s.target) releaseCanvasTarget(s.target);
      s.target = main ? createCanvasTarget(main, () => s.tabRender) : null;
    }
  };
  setTargets(d.surfaces);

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
    if (s.target) releaseCanvasTarget(s.target);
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
    const tab = s.surfaces.tab;
    if (tab) {
      // the tab: its aspect, at most the preset's size x scale; the canvas = the render size
      const fit = fitViewResolutionRenderHost(d.host, tab.size(), s.settings.scale);
      s.tabResolution = fit.resolution;
      s.tabRender = fit.render;
    }
    const texture = g && s.target ? canvasTargetTexture(s.target, d.host) : null;
    if (!game || !g || !texture || !s.target) {
      s.inputs = null;
      s.copy = null;
      return null;
    }
    const size = tab
      ? { ...s.tabRender }
      : viewRenderSizeRenderHost(d.host, canvasTargetSize(s.target), s.settings.scale);
    if (!camera.framed) camera.framed = frame();
    const cam = sceneCameraFrame(free, game.cam, size.width, size.height);
    packCamera(cam, s.data);
    g.device.queue.writeBuffer(g.buf, 0, s.data);
    s.size = size;
    s.cam = cam;
    s.inputs = { cam, cameraBuffer: game.cameraBuffer, capture: game.capture };
    s.copy = { src: g.buf, dst: game.cameraBuffer };
    return texture;
  };

  const plan = (): ViewModePlan => (s.plan ??= viewModePlan(s.settings));

  const hostView: HostView = {
    name: SCENE_VIEW,
    canvasSize: () => (s.target ? canvasTargetSize(s.target) : { width: 1, height: 1 }),
    output,
    resolution: () => (s.surfaces.tab ? s.tabResolution : null),
    afterSubmit: () =>
      s.surfaces.tab?.onFrame(
        s.cam
          ? sceneFrameCamera(
              s.cam,
              d.cameras?.(),
              d.docSeq?.(),
              d.inputSeq?.(),
              d.overrides?.(),
              d.effective?.(),
            )
          : null,
      ),
    camera: () => s.inputs,
    get scale() {
      return s.settings.scale;
    },
    get divisor() {
      return divisorNow();
    },
    // V402: View Mode + Show Flags (the game view never reads these)
    get exclude() {
      return plan().exclude;
    },
    bloom: () => plan().bloom,
    get queues() {
      return sceneQueues(plan().post);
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
    setSettings: (patch) => {
      s.settings = mergeSceneSettings(s.settings, patch);
      s.plan = null;
      return s.settings;
    },
    plan,
    boost,
    divisor: divisorNow,
    input: (i) => {
      boost();
      if (i.kind === 'look') lookFreeCamera(free, i);
      else applyFreeCameraInput(free, i, () => void frame());
    },
    setSurfaces: (next) => {
      if (!s.disposed) setTargets(next);
    },
    renderSize: () => ({ ...s.size }),
    lastCam: () => s.cam,
    helperFrame: (cam) => {
      const tab = s.surfaces.tab;
      const viewport = tab?.viewportCss?.() ?? null;
      const pxPerCss = linePxPerCss({
        renderWidth: cam.outputWidth,
        viewportCssWidth: viewport?.width ?? null,
        tabPxWidth: tab ? tab.size().width : null,
        scale: s.settings.scale,
        dpr: globalThis.devicePixelRatio || 1,
      });
      const parts = tab?.parts?.(() =>
        sceneFrameCamera(
          cam,
          d.cameras?.(),
          d.docSeq?.(),
          d.inputSeq?.(),
          d.overrides?.(),
          d.effective?.(),
        ),
      );
      // SV02c: the icons at the editor's layout (CSS px of `viewport`), the first selected tinted
      const icons =
        parts && viewport ? iconBillboardsOf(parts.iconLayouts, parts.selected[0] ?? null) : [];
      // SV02d: the transform gizmo from the same parts (the layouts the editor hit-tests)
      const gizmo = gizmoMeshOf({
        gizmo: parts?.gizmo ?? null,
        layout: parts?.layout ?? null,
        rotate: parts?.rotate ?? null,
        scale: parts?.scale ?? null,
      });
      // SV02e: the selection outline's ids
      const selected = parts?.selected ?? [];
      return { pxPerCss, lines: parts?.lines ?? [], icons, viewport, gizmo, selected };
    },
    dispose: () => {
      if (s.disposed) return;
      s.disposed = true;
      removeView();
      removePass();
      releaseGpu();
    },
  };
}
