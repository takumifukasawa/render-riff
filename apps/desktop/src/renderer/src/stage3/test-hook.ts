/**
 * Stage-3 test hook (T311), installed ONLY with the test hooks build flag (live/test-hooks.ts),
 * for the M1-M3 e2e on a looping recording and for the GPU budget measurement:
 *
 *   window.__renderRiffStage3 = {
 *     state()              view state + canvas size + render size + placed cube centre / size (world)
 *     placeCube()          as the C key (in front of the live rig pose)
 *     placeCubeFromPose(cameraToWorld, distance, size)   place from an explicit pose
 *     project(world, view?) world point -> {u, v (render target 0..1, top-left), distance (view z, m)} | null
 *                          (`view` 'game' default, or 'scene': the scene view's last camera, SC02)
 *     sampleColors()       one frame's canvas pixels classified by colour (cube / marker / hand),
 *                          read inside the letterbox rect (so u, v are render-target 0..1 too)
 *     cameras()            C401 the Main Camera's live (id / name), mode, background weight, blend weight
 *     setFreeThrottle(v) (the first free-particles lane), freeOffset(), frameTimes(reset?) -> submit -> GPU-done wall ms per frame
 *     sceneCamera()        the scene view's camera-to-world (T421), null while closed
 *     gameCamera()         the game view's camera-to-world of its last frame (SC02)
 *     meshes()             SC02 scene mesh pass stats (instances, rebuilds, uploads, capacity)
 *     meshBounds()         SA04 the world box of the mesh instances as packed (null = none)
 *     recordMesh(world) / recordedMesh()   M2F the looks of the mesh there, frame by frame
 *     systems()            SC02 systems the rendered scene turns on (free particles, capture, grid count)
 *     lights()             T414 the lighting pass's light list (count, rebuilds, packed floats)
 *     setLighting(v)       T414 `lighting.*` params (enabled / direct / ambient)
 *     gameViewProj()       T415 the game view's viewProj of its last frame (column-major)
 *     shadow()             T415 shadow provider stats (active, fit, light index, draws, casters)
 *     setShadow(v)         T415 `shadow.*` params (enabled / resolution / bias / normalBias / pcfRadius / distance)
 *     sdf()                T416 SDF pass stats (drawn / skipped objects, maps, depth copies, shadow draws)
 *     setSdf(v)            T416 `sdf.*` params (enabled / maxSteps / epsilon / normalEpsilon / earlyOut / castShadows)
 *   }
 *
 * `sampleColors` runs inside the frame task right after the submit (Stage3View.afterFrame), the
 * only moment a WebGPU canvas can be read back with drawImage.
 */
import { setParamAny } from '@render-riff/params';
import { ORBIT_PARAM_IDS } from '@render-riff/scene';
import { mat4, transformPoint } from './camera/mat4';
import type { Stage3View } from './view/stage3-view';
import {
  cubeModelStage3View,
  getStateStage3View,
  renderSizeStage3View,
  placeCubeStage3View,
  placeCubeFromPoseStage3View,
  canvasRectStage3View,
  sceneStage3View,
} from './view/stage3-view';
import { recordMeshLook, type MeshLookFrames } from './mesh-look-probe';
import { statsMeshPass, type MeshPassStats } from './scene/mesh-pass';
import { meshInstanceBounds, type MeshBounds } from './scene/mesh-instances';
import {
  statsSdfPass,
  type DirectionalShadowStats,
  type SdfPassStats,
} from '@render-riff/render-graph/standard';

export interface ColorBlob {
  count: number;
  /** Centroid, render target 0..1 (top-left origin); null when count = 0. */
  cx: number | null;
  cy: number | null;
}
export interface ColorSample {
  /** Sampled pixels (the canvas's letterbox rect is drawn at 1/SCALE size). */
  total: number;
  frameId: number | null;
  cube: ColorBlob;
  marker: ColorBlob;
  hand: ColorBlob;
}

export interface Stage3TestHook {
  state(): ReturnType<typeof getStateStage3View> & {
    canvas: { width: number; height: number };
    /** Render target size (render resolution x the view's scale). */
    render: { width: number; height: number };
    cube: { center: [number, number, number]; size: number } | null;
  };
  placeCube(): boolean;
  placeCubeFromPose(cameraToWorld: number[], distance: number, size: number): void;
  project(
    world: [number, number, number],
    view?: 'game' | 'scene',
  ): { u: number; v: number; distance: number } | null;
  sampleColors(): Promise<ColorSample>;
  /** C401: the Main Camera's effective live camera and the blend (set live with a scene edit). */
  cameras(): {
    live: string | null;
    liveName: string | null;
    mode: 'phone' | 'free';
    background: number;
    blend: number;
  };
  /** Throttle of the first free-particles entity's lane. */
  setFreeThrottle(v: number): void;
  /** `vfx.free-particles.world.*`: the anchor + the offset params, m (a free lane's entity adds). */
  freeOffset(): [number, number, number];
  frameTimes(reset?: boolean): number[];
  /** The scene view's camera (cameraToWorld of its last frame), null while it is closed (T421). */
  sceneCamera(): number[] | null;
  /**
   * V401: place the scene view's orbit camera; `game` (C401): the default Orbit params
   * (`camera.orbitYaw` / `orbitPitch` / `orbitDistance`; radians here, the target is ignored:
   * the default Orbit (C402: on the Main Camera) orbits its authored position, the origin).
   */
  setViewCamera(
    which: 'scene' | 'game',
    state: { target: [number, number, number]; yaw: number; pitch: number; distance: number },
  ): void;
  /** The game view's camera (cameraToWorld of its last frame), null before the first (SC02). */
  gameCamera(): number[] | null;
  meshes(): MeshPassStats;
  /** SA04: the world box of the mesh instances as the pass packed them (the effective scene). */
  meshBounds(): MeshBounds | null;
  /** M2F: note what the mesh at `world` is drawn with in every frame (not with `sampleColors`). */
  recordMesh(world: [number, number, number]): void;
  /** The looks since `recordMesh`, in order; ends it. */
  recordedMesh(): MeshLookFrames[];
  systems(): { particles: boolean; capture: boolean; grids: number; revision: number };
  lights(): { count: number; rebuilds: number; data: number[] };
  setLighting(v: { enabled?: boolean; direct?: number; ambient?: number }): void;
  gameViewProj(): number[] | null;
  shadow(): DirectionalShadowStats & { casters: string[]; meshShadowDraws: number };
  setShadow(v: {
    enabled?: boolean;
    resolution?: string;
    bias?: number;
    normalBias?: number;
    pcfRadius?: number;
    distance?: number;
  }): void;
  sdf(): SdfPassStats & { objects: number; rebuilds: number };
  setSdf(v: {
    enabled?: boolean;
    maxSteps?: number;
    epsilon?: number;
    normalEpsilon?: number;
    earlyOut?: boolean;
    castShadows?: boolean;
  }): void;
}

/** What the hook needs of the free-particles lanes (FU3). */
export type Stage3TestFree = {
  /** Some free-particles lane runs. */
  running(): boolean;
  setThrottle(v: number): void;
  offset(): [number, number, number];
};

declare global {
  interface Window {
    __renderRiffStage3?: Stage3TestHook;
  }
}

/** Same build flags as live/test-hooks.ts (literal reads, so Vite strips them from production). */
export const STAGE3_TEST_HOOK =
  import.meta.env.VITE_RENDER_RIFF_TEST_HOOKS === '1' ||
  import.meta.env.VITE_RENDER_RIFF_SELFTEST === '1';

const SCALE = 2;

/**
 * Colour classes. The cube is lit multiplicatively (colour x 0.35..1), so its channel RATIOS stay
 * orange (g/r ~ 0.55, b/r ~ 0.15); the demo clip's desk / skin / marker colours are chosen apart.
 */
export function classify(r: number, g: number, b: number): 'cube' | 'marker' | 'hand' | null {
  if (r > 50 && g / r > 0.45 && g / r < 0.65 && b / r < 0.25) return 'cube';
  if (r > 150 && b > 130 && g < 90) return 'marker';
  if (r > 170 && g > 130 && b > 110 && r - b < 110 && r > g && g > b) return 'hand';
  return null;
}

export function installStage3TestHook(
  view: Stage3View,
  canvas: HTMLCanvasElement,
  free: Stage3TestFree,
): () => void {
  let endRecord: (() => MeshLookFrames[]) | null = null;
  const hook: Stage3TestHook = {
    state: () => {
      const m = cubeModelStage3View(view);
      return {
        ...getStateStage3View(view),
        canvas: { width: canvas.width, height: canvas.height },
        render: renderSizeStage3View(view),
        cube: m
          ? {
              center: [m[12]!, m[13]!, m[14]!],
              size: Math.hypot(m[0]!, m[1]!, m[2]!),
            }
          : null,
      };
    },
    placeCube: () => placeCubeStage3View(view),
    placeCubeFromPose: (c, d, s) => placeCubeFromPoseStage3View(view, mat4(c), d, s),
    project: (w, which = 'game') => {
      const cam = which === 'scene' ? (sceneStage3View(view)?.lastCam() ?? null) : view.lastCam;
      if (!cam) return null;
      const p = transformPoint(cam.viewProj, w);
      // transformPoint divides by clip w; the view-space distance comes from the view matrix
      const v = transformPoint(cam.view, w);
      return { u: (p[0] + 1) / 2, v: (1 - p[1]) / 2, distance: -v[2] };
    },
    sampleColors: () =>
      new Promise<ColorSample>((resolve) => {
        view.afterFrame = () => {
          view.afterFrame = null;
          // T404: the render target is blitted letterboxed into the canvas: sample that rect only
          const r = canvasRectStage3View(view);
          const w = Math.max(1, Math.floor(r.width / SCALE));
          const h = Math.max(1, Math.floor(r.height / SCALE));
          const c2 = new OffscreenCanvas(w, h);
          const ctx = c2.getContext('2d', { willReadFrequently: true })!;
          ctx.drawImage(canvas, r.x, r.y, r.width, r.height, 0, 0, w, h);
          const px = ctx.getImageData(0, 0, w, h).data;
          const acc = {
            cube: { n: 0, x: 0, y: 0 },
            marker: { n: 0, x: 0, y: 0 },
            hand: { n: 0, x: 0, y: 0 },
          };
          for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
              const i = (y * w + x) * 4;
              const k = classify(px[i]!, px[i + 1]!, px[i + 2]!);
              if (!k) continue;
              acc[k].n++;
              acc[k].x += x;
              acc[k].y += y;
            }
          }
          const blob = (a: { n: number; x: number; y: number }): ColorBlob => ({
            count: a.n,
            cx: a.n ? (a.x / a.n + 0.5) / w : null,
            cy: a.n ? (a.y / a.n + 0.5) / h : null,
          });
          resolve({
            total: w * h,
            frameId: getStateStage3View(view).lastFrameId,
            cube: blob(acc.cube),
            marker: blob(acc.marker),
            hand: blob(acc.hand),
          });
        };
      }),
    cameras: () => ({
      live: view.cameras.live,
      liveName: view.state.liveName,
      mode: view.cameras.mode,
      background: view.state.firstPersonWeight,
      blend: view.cameras.blend.w,
    }),
    setFreeThrottle: (v) => free.setThrottle(v),
    freeOffset: () => free.offset(),
    frameTimes: (reset = false) => {
      view.frameGpuWallMs ??= [];
      const out = view.frameGpuWallMs.slice();
      if (reset) view.frameGpuWallMs.length = 0;
      return out;
    },
    setViewCamera: (which, s) => {
      if (which === 'game') {
        const deg = 180 / Math.PI;
        view.o.setParam?.(ORBIT_PARAM_IDS.yaw, s.yaw * deg);
        view.o.setParam?.(ORBIT_PARAM_IDS.pitch, s.pitch * deg);
        view.o.setParam?.(ORBIT_PARAM_IDS.distance, s.distance);
        return;
      }
      Object.assign(view.sceneCamera.free.state, {
        target: [...s.target],
        yaw: s.yaw,
        pitch: s.pitch,
        distance: s.distance,
      });
      view.sceneCamera.framed = true;
    },
    sceneCamera: () => {
      const c = sceneStage3View(view)?.lastCam();
      return c ? Array.from(c.invView) : null;
    },
    gameCamera: () => (view.lastCam ? Array.from(view.lastCam.invView) : null),
    meshes: () => statsMeshPass(view.meshPass),
    meshBounds: () => meshInstanceBounds(view.meshPass.instances),
    recordMesh: (w) => void (endRecord = recordMeshLook(view, w)),
    recordedMesh: () => {
      const looks = endRecord?.() ?? [];
      endRecord = null;
      return looks;
    },
    lights: () => ({
      count: view.lights.list.count,
      rebuilds: view.lights.rebuilds,
      data: Array.from(view.lights.list.data.slice(0, view.lights.list.count * 12)),
    }),
    setLighting: (v) => {
      for (const [k, x] of Object.entries(v)) if (x !== undefined) setParamAny(view.lighting, k, x);
    },
    gameViewProj: () => (view.lastCam ? Array.from(view.lastCam.viewProj) : null),
    shadow: () => ({
      ...view.shadow.stats(),
      casters: [...view.shadowCasters].map((p) => p.name),
      meshShadowDraws: view.meshPass.shadowDraws,
    }),
    setShadow: (v) => {
      for (const [k, x] of Object.entries(v))
        if (x !== undefined) setParamAny(view.shadowParams, k, x);
    },
    sdf: () => ({
      ...statsSdfPass(view.sdfPass),
      objects: view.sdfObjects.list.length,
      rebuilds: view.sdfObjects.rebuilds,
    }),
    setSdf: (v) => {
      for (const [k, x] of Object.entries(v))
        if (x !== undefined) setParamAny(view.sdfParams, k, x);
    },
    systems: () => ({
      particles: free.running(),
      capture: view.systems.capture,
      grids: view.systems.grids.length,
      revision: view.systems.revision,
    }),
  };
  window.__renderRiffStage3 = hook;
  return () => {
    view.afterFrame = null;
    view.frameGpuWallMs = null;
    if (window.__renderRiffStage3 === hook) delete window.__renderRiffStage3;
  };
}
