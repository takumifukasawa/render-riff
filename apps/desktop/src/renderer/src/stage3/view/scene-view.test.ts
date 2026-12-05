import type { SceneFrameCamera } from '../../host/scene-tab-stream';
import { describe, expect, it, vi } from 'vitest';
import type { GraphPass } from '@render-riff/render-graph';
import type { HostView, RenderHost } from '../../host/render-host';

// The view is driven with a stub host (below): route the RenderHost functions
// (`<member>RenderHost(host, ...)`) to the stub's member of the same name.
vi.mock('../../host/render-host', async (importActual) => {
  const actual = await importActual<Record<string, unknown>>();
  const out: Record<string, unknown> = { ...actual };
  for (const [k, v] of Object.entries(actual)) {
    if (typeof v !== 'function' || !k.endsWith('RenderHost') || k === 'createRenderHost') continue;
    const member = k.slice(0, -'RenderHost'.length);
    out[k] = (h: Record<string, unknown>, ...a: unknown[]) =>
      typeof h[member] === 'function'
        ? (h[member] as (...x: unknown[]) => unknown)(...a)
        : member in h
          ? h[member]
          : (v as (...x: unknown[]) => unknown)(h, ...a);
  }
  return out;
});
import {
  captureViewCameraRig,
  createCameraRig,
  pushCaptureCameraRig,
  frameCameraRig,
  type CameraRig,
} from '../camera/camera-rig';
import { perspectiveFov } from '../camera/conventions';
import { identity } from '../camera/mat4';
import { createViewCamera, gizmoLayout, WORLD_BASIS } from '../../scene-view/gizmo-math';
import { EMPTY_GIZMO_MESH, gizmoMeshOf } from './gizmo-mesh';
import type { SceneViewGizmo } from '../../scene-view/scene-view-parts';
import { createFreeCamera, cameraToWorldFreeCamera } from '../camera/free-camera';
import { CAMERA_UNIFORM_BYTES } from '../camera/uniforms';
import {
  createSceneCamera,
  createSceneView,
  SCENE_BOOST_MS,
  DEFAULT_SCENE_SETTINGS,
  defaultSceneCameraState,
  mergeSceneSettings,
  SCENE_CAMERA_PASS,
  SCENE_VIEW,
  sceneCameraFrame,
  sceneQueues,
} from './scene-view';

vi.stubGlobal('GPUBufferUsage', { COPY_SRC: 4, COPY_DST: 8 });

/** The game frame the rig gives: the capture view when there is one (C401: iPhone Camera live). */
function gameFrame(rig: CameraRig, w: number, h: number) {
  const c = captureViewCameraRig(rig, 0, w, h);
  const view = c.pose
    ? { cameraToWorld: c.pose, proj: c.proj!, near: c.near, far: c.far, background: 1 }
    : {
        cameraToWorld: identity(),
        proj: perspectiveFov(40, w / h, c.near, c.far),
        near: c.near,
        far: c.far,
        background: 0,
      };
  return frameCameraRig(rig, c, view, c.pose ? 'phone' : 'free', w, h);
}

describe('scene view (T421)', () => {
  it('settings: defaults 0.5 scale / every other frame / post on; invalid changes are ignored', () => {
    expect(DEFAULT_SCENE_SETTINGS).toEqual({
      post: true,
      scale: 0.5,
      divisor: 2,
      gizmos: true,
      viewMode: 'lit',
      flags: { bloom: true, shadows: true, lighting: true, sdf: true, particles: true },
    });
    const s = mergeSceneSettings({ ...DEFAULT_SCENE_SETTINGS }, { scale: 0.25, divisor: 1 });
    expect(s).toEqual({ ...DEFAULT_SCENE_SETTINGS, scale: 0.25, divisor: 1 });
    expect(mergeSceneSettings(s, { scale: 0, divisor: 1.5, post: 'no' as never })).toEqual(s);
    expect(mergeSceneSettings(s, { scale: 2, divisor: 99 })).toEqual(s);
  });

  it('post off drops only the post queue', () => {
    expect(sceneQueues(true)).toBeUndefined();
    expect(sceneQueues(false)).toEqual([
      'opaque',
      'background',
      'sdf', // T416
      'shadow',
      'lighting', // T414
      'transparent',
      'overlay',
      'encode',
      'hud',
      'present',
    ]);
  });

  it('the scene camera is its own free camera at the scene size, third person, same capture', () => {
    const rig = createCameraRig();
    pushCaptureCameraRig(rig, {
      time: 0,
      localMs: 0,
      cameraToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.5, 1.2, 0, 1],
      intrinsics: { fx: 500, fy: 500, cx: 320, cy: 240, referenceWidth: 640, referenceHeight: 480 },
    });
    const game = gameFrame(rig, 1920, 1080);
    expect(game.firstPersonWeight).toBe(1);
    const free = createFreeCamera(defaultSceneCameraState());
    const cam = sceneCameraFrame(free, game, 960, 540);
    expect(cam.mode).toBe('free');
    expect(cam.firstPersonWeight).toBe(0);
    expect([cam.outputWidth, cam.outputHeight]).toEqual([960, 540]);
    expect(cam.invView).toEqual(cameraToWorldFreeCamera(free));
    expect(cam.viewProj).not.toEqual(game.viewProj);
    expect(cam.captureCameraToWorld).toEqual(game.captureCameraToWorld);
    expect(cam.hasCapture).toBe(true);
  });

  it('renders only with game inputs; copies its camera over the game buffer in the scene view only; dispose removes it', () => {
    const writes: unknown[] = [];
    const buffers: { destroy: () => void; size: number }[] = [];
    const device = {
      createBuffer: vi.fn((d: { size: number }) => {
        const b = { size: d.size, destroy: vi.fn() };
        buffers.push(b);
        return b;
      }),
      queue: { writeBuffer: (...a: unknown[]) => void writes.push(a) },
      limits: { maxTextureDimension2D: 8192 },
    };
    const canvasTex = { label: 'monitor canvas' };
    const context = { getCurrentTexture: () => canvasTex, unconfigure: vi.fn() };
    const passes: { pass: GraphPass; at: unknown; removed: boolean }[] = [];
    let view: HostView | null = null;
    const host = {
      device,
      configureCanvas: vi.fn(() => ({ context, format: 'bgra8unorm' })),
      viewRenderSize: (c: { width: number; height: number }, scale: number) => ({
        width: c.width * scale,
        height: c.height * scale,
      }),
      addPass: (pass: GraphPass, at: unknown) => {
        const e = { pass, at, removed: false };
        passes.push(e);
        return () => void (e.removed = true);
      },
      addView: (v: HostView) => {
        view = v;
        return () => void (view = null);
      },
    } as unknown as RenderHost;
    // a canvas in a monitor window with DPR 2
    const canvas = {
      width: 300,
      height: 150,
      clientWidth: 960,
      clientHeight: 540,
      ownerDocument: { defaultView: { devicePixelRatio: 2 } },
    } as unknown as HTMLCanvasElement;
    const rig = createCameraRig();
    const gameCam = gameFrame(rig, 1920, 1080);
    const gameBuf = { label: 'game camera' } as unknown as GPUBuffer;
    let game: { cam: typeof gameCam; cameraBuffer: GPUBuffer; capture: never } | null = null;
    let clock = 0;
    const sv = createSceneView({
      host,
      surfaces: { tab: null, monitor: canvas },
      game: () => game,
      capturePose: () => null,
      now: () => clock,
    });
    expect(passes[0]!.at).toEqual({ after: 'stage3-clear' });
    expect(passes[0]!.pass).toMatchObject({ name: SCENE_CAMERA_PASS, views: [SCENE_VIEW] });
    const v = view! as HostView;
    expect(v.name).toBe(SCENE_VIEW);
    expect([v.scale, v.divisor, v.queues]).toEqual([0.5, 2, undefined]);
    // no game inputs this frame: nothing
    expect(v.output()).toBeNull();
    game = { cam: gameCam, cameraBuffer: gameBuf, capture: {} as never };
    expect(v.output()).toBe(canvasTex);
    expect([canvas.width, canvas.height]).toEqual([1920, 1080]);
    expect(sv.renderSize()).toEqual({ width: 960, height: 540 });
    expect(writes.length).toBe(1);
    const inputs = v.camera() as { cam: { outputWidth: number }; cameraBuffer: GPUBuffer };
    expect(inputs.cam.outputWidth).toBe(960);
    expect(inputs.cameraBuffer).toBe(gameBuf);
    const encoder = { copyBufferToBuffer: vi.fn() };
    passes[0]!.pass.encode!(encoder as unknown as GPUCommandEncoder, {} as never);
    expect(encoder.copyBufferToBuffer).toHaveBeenCalledWith(
      buffers[0],
      0,
      gameBuf,
      0,
      CAMERA_UNIFORM_BYTES,
    );
    // input moves its own camera only
    const before = cameraToWorldFreeCamera(sv.free);
    sv.input({ kind: 'wheel', deltaY: 300 });
    expect(cameraToWorldFreeCamera(sv.free)).not.toEqual(before);
    // RF02: the input boosted the view (every frame) for SCENE_BOOST_MS, then the setting again
    expect(v.divisor).toBe(1);
    clock += SCENE_BOOST_MS;
    expect(v.divisor).toBe(2);
    sv.setSettings({ post: false, divisor: 3 });
    expect([v.divisor, v.queues?.includes('post')]).toEqual([3, false]);
    // RF02: a scene document edit boosts too (engine-service on `sceneDoc.ops`); a second one
    // while boosted extends the window from its own time
    sv.boost();
    expect([v.divisor, sv.divisor()]).toEqual([1, 1]);
    clock += SCENE_BOOST_MS - 1;
    sv.boost();
    clock += SCENE_BOOST_MS - 1;
    expect(v.divisor).toBe(1);
    clock += 1;
    expect(v.divisor).toBe(3);
    // V402: View Mode + Show Flags are read live by the host (exclude / queues / bloom)
    sv.setSettings({
      post: true,
      divisor: 2,
      viewMode: 'normal',
      flags: { bloom: false } as never,
    });
    expect(v.exclude).toEqual(expect.arrayContaining(['lighting', 'bloom']));
    expect([v.queues?.includes('post'), v.bloom!()]).toEqual([false, false]);
    sv.setSettings({ viewMode: 'lit', flags: { bloom: true } as never });
    expect([v.exclude, v.queues, v.bloom!()]).toEqual([[], undefined, true]);
    sv.dispose();
    expect(view).toBeNull();
    expect(passes[0]!.removed).toBe(true);
    expect(buffers[0]!.destroy).toHaveBeenCalled();
    expect(context.unconfigure).toHaveBeenCalled();
  });

  it('SC08: the tab renders at its aspect fitted into preset x scale, canvas = render size; monitor mirrored; camera kept', () => {
    const device = {
      createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
      queue: { writeBuffer: () => {} },
      limits: { maxTextureDimension2D: 8192 },
    };
    const textures = new Map<string, { label: string }>();
    const contextOf = (name: string) => {
      const tex = { label: name };
      textures.set(name, tex);
      return { getCurrentTexture: () => tex, unconfigure: vi.fn() };
    };
    let view: HostView | null = null;
    const host = {
      device,
      preset: '1080p',
      configureCanvas: vi.fn((c: { name: string }) => ({
        context: contextOf(c.name),
        format: 'bgra8unorm',
      })),
      viewRenderSize: (c: { width: number; height: number }, scale: number) => ({
        width: c.width * scale,
        height: c.height * scale,
      }),
      addPass: () => () => {},
      addView: (v: HostView) => {
        view = v;
        return () => void (view = null);
      },
    } as unknown as RenderHost;
    const tabCanvas = { name: 'tab', width: 300, height: 150 } as unknown as HTMLCanvasElement;
    const monitor = {
      name: 'monitor',
      width: 300,
      height: 150,
      clientWidth: 640,
      clientHeight: 360,
      ownerDocument: { defaultView: { devicePixelRatio: 1 } },
    } as unknown as HTMLCanvasElement;
    let tabSize = { width: 3200, height: 1800 }; // a 1600 x 900 CSS tab at dpr 2
    const onFrame = vi.fn();
    const tab = { canvas: tabCanvas, size: () => tabSize, onFrame };
    const rig = createCameraRig();
    const game = {
      cam: gameFrame(rig, 1920, 1080),
      cameraBuffer: {} as GPUBuffer,
      capture: {} as never,
    };
    const camera = createSceneCamera();
    const sv = createSceneView({
      host,
      surfaces: { tab, monitor: null },
      camera,
      game: () => game,
      capturePose: () => null,
    });
    expect(sv.free).toBe(camera.free);
    const v = view! as HostView;
    expect(v.output()).toBe(textures.get('tab'));
    expect(v.resolution!()).toEqual({ width: 1920, height: 1080 });
    expect([tabCanvas.width, tabCanvas.height]).toEqual([960, 540]);
    expect(sv.renderSize()).toEqual({ width: 960, height: 540 });
    expect(v.monitor!()).toBeNull();
    v.afterSubmit!();
    expect(onFrame).toHaveBeenCalledTimes(1);
    // SC04: the frame's camera goes with it (view / projection of this frame, render size)
    const sent = onFrame.mock.calls[0]![0] as SceneFrameCamera;
    const last = sv.lastCam()!;
    expect(sent.view).toEqual(Array.from(last.view));
    expect(sent.proj).toEqual(Array.from(last.proj));
    expect([sent.width, sent.height]).toEqual([960, 540]);
    // RF02: the editor batch the frame shows rides along (absent without a source)
    expect('docSeq' in sent).toBe(false);
    // a tall, small tab: its own aspect, below the preset box
    tabSize = { width: 400, height: 800 };
    v.output();
    expect(v.resolution!()).toEqual({ width: 400, height: 800 });
    expect([tabCanvas.width, tabCanvas.height]).toEqual([200, 400]);
    // the monitor opens too: the view stays in the tab's canvas and is presented into the monitor
    sv.setSurfaces({ tab, monitor });
    v.output();
    expect(v.monitor!()).toBe(textures.get('monitor'));
    // the tab hides: the monitor becomes the main target (preset resolution, CSS x dpr canvas)
    sv.setSurfaces({ tab: null, monitor });
    expect(v.output()).toBe(textures.get('monitor'));
    expect(v.resolution!()).toBeNull();
    expect([monitor.width, monitor.height]).toEqual([640, 360]);
    expect(v.monitor!()).toBeNull();
    v.afterSubmit!();
    expect(onFrame).toHaveBeenCalledTimes(1);
    sv.input({ kind: 'wheel', deltaY: 300 });
    const moved = cameraToWorldFreeCamera(camera.free);
    sv.dispose();
    // a new view with the same camera starts where the user left it
    createSceneView({
      host,
      surfaces: { tab, monitor: null },
      camera,
      game: () => game,
      capturePose: () => null,
    });
    expect(cameraToWorldFreeCamera(camera.free)).toEqual(moved);
  });

  it('SV02b: the helper frame asks the tab for the parts with the camera being drawn; widths in CSS px', () => {
    const device = {
      createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
      queue: { writeBuffer: () => {} },
      limits: { maxTextureDimension2D: 8192 },
    };
    let view: HostView | null = null;
    const host = {
      device,
      preset: '1080p',
      configureCanvas: vi.fn(() => ({
        context: { getCurrentTexture: () => ({}), unconfigure: vi.fn() },
        format: 'bgra8unorm',
      })),
      viewRenderSize: (c: { width: number; height: number }, scale: number) => ({
        width: c.width * scale,
        height: c.height * scale,
      }),
      addPass: () => () => {},
      addView: (v: HostView) => {
        view = v;
        return () => void (view = null);
      },
    } as unknown as RenderHost;
    const tabCanvas = { width: 300, height: 150 } as unknown as HTMLCanvasElement;
    const line = {
      a: [0, 0, 0],
      b: [1, 0, 0],
      color: 'camera',
      dashed: false,
      arrow: false,
      ghost: false,
      alpha: 1,
      depth: 'test',
    } as const;
    // SV02h: a frustum plane fill
    const fill = {
      points: [
        [0, 0, 0],
        [1, 0, 0],
        [1, 1, 0],
      ],
      color: 'camera',
      ghost: false,
      alpha: 0.08,
      depth: 'test',
    } as const;
    let viewport: { width: number; height: number } | null = null;
    let gizmoParts: Record<string, unknown> = {};
    const asked: SceneFrameCamera[] = [];
    const tab = {
      canvas: tabCanvas,
      size: () => ({ width: 3200, height: 1800 }),
      onFrame: vi.fn(),
      parts: (cam: () => SceneFrameCamera) => {
        if (!viewport) return null;
        asked.push(cam());
        return {
          lines: [line],
          fills: [fill],
          iconLayouts: [
            { id: 'c', icon: 'camera', x: 40, y: 30, w: 2 },
            { id: 'l', icon: 'light-point', x: 50, y: 60, w: 1, ghost: true },
          ],
          selected: ['l'],
          ...gizmoParts,
        } as never;
      },
      viewportCss: () => viewport,
    };
    const rig = createCameraRig();
    const game = { cam: gameFrame(rig, 1920, 1080), cameraBuffer: {} as GPUBuffer, capture: {} };
    const sv = createSceneView({
      host,
      surfaces: { tab, monitor: null },
      game: () => game as never,
      capturePose: () => null,
      cameras: () => [{ id: 'c', c2w: [], proj: [], live: false }],
    });
    (view as HostView | null)!.output();
    const cam = sv.lastCam()!;
    expect([cam.outputWidth, cam.outputHeight]).toEqual([960, 540]);
    // no editor state (flag off): no editor lines, the width from the tab size x this page's dpr
    const dpr = globalThis.devicePixelRatio || 1;
    expect(sv.helperFrame(cam)).toEqual({
      pxPerCss: (960 / 3200) * dpr,
      lines: [],
      fills: [],
      icons: [],
      viewport: null,
      gizmo: EMPTY_GIZMO_MESH,
      // SV02e: no editor state = nothing selected (no outline)
      selected: [],
    });
    expect(asked).toEqual([]);
    // the editor sent its state: its lines, computed with this frame's camera (+ the cameras)
    viewport = { width: 1600, height: 900 };
    // SV02c: + the icons at the editor's layout (CSS px of its viewport), the first selected tinted
    expect(sv.helperFrame(cam)).toEqual({
      pxPerCss: 960 / 1600,
      lines: [line],
      fills: [fill],
      icons: [
        { id: 'c', icon: 'camera', x: 40, y: 30, selected: false, ghost: false },
        { id: 'l', icon: 'light-point', x: 50, y: 60, selected: true, ghost: true },
      ],
      viewport: { width: 1600, height: 900 },
      gizmo: EMPTY_GIZMO_MESH,
      // SV02e: the editor's selection (the outline's mask ids)
      selected: ['l'],
    });
    // SV02d: a gizmo target + its move layout -> the solid gizmo mesh of those parts
    const vc = createViewCamera(asked[0]!, 1600, 900)!;
    const layout = gizmoLayout(vc, [0, 0, 0], WORLD_BASIS);
    const gizmo: SceneViewGizmo = {
      target: 'c',
      tool: 'move',
      space: 'world',
      origin: [0, 0, 0],
      basis: WORLD_BASIS,
      hover: 'x',
      active: null,
      locked: null,
      ghost: false,
      box: false,
    };
    gizmoParts = { gizmo, layout, rotate: null };
    const withGizmo = sv.helperFrame(cam).gizmo!;
    expect(withGizmo).toEqual(gizmoMeshOf({ gizmo, layout, rotate: null }));
    expect(withGizmo.parts.length).toBeGreaterThan(0);
    expect(asked[0]!.view).toEqual(Array.from(cam.view));
    expect(asked[0]!.cameras?.map((c) => c.id)).toEqual(['c']);
    sv.dispose();
  });
});

describe('G401 pilot look', () => {
  it('eye exact, looking along forward; steeper than 85 deg clamped; fov only', async () => {
    const { lookFreeCamera } = await import('./scene-view');
    const { createFreeCamera, cameraToWorldFreeCamera, eyeFreeCamera } =
      await import('../camera/free-camera');
    const free = createFreeCamera();
    lookFreeCamera(free, { eye: [1, 2, 3], forward: [0, -0.5, -1], distance: 2, fovYDeg: 60 });
    const eye = eyeFreeCamera(free);
    for (let k = 0; k < 3; k++) expect(eye[k]).toBeCloseTo([1, 2, 3][k]!, 9);
    const m = cameraToWorldFreeCamera(free);
    const l = Math.hypot(0.5, 1);
    expect(-m[8]!).toBeCloseTo(0, 9);
    expect(-m[9]!).toBeCloseTo(-0.5 / l, 9);
    expect(-m[10]!).toBeCloseTo(-1 / l, 9);
    expect(free.state.fovYDeg).toBe(60);
    expect(free.state.distance).toBe(2);
    // straight down: clamped to 85 deg, the eye still exact
    lookFreeCamera(free, { eye: [0, 3, 0], forward: [0, -1, 0] });
    expect(free.state.pitch).toBeCloseTo((85 * Math.PI) / 180, 9);
    const e2 = eyeFreeCamera(free);
    for (let k = 0; k < 3; k++) expect(e2[k]).toBeCloseTo([0, 3, 0][k]!, 9);
    // fov only; bad values ignored
    lookFreeCamera(free, { fovYDeg: 40, eye: [Number.NaN, 0, 0], forward: [0, 0, -1] });
    expect(free.state.fovYDeg).toBe(40);
    expect(eyeFreeCamera(free)[1]).toBeCloseTo(3, 9);
  });
});

describe('G402 pilot in place (roll kept)', () => {
  const rolled30 = () => {
    // forward -Z, up tilted 30 deg about the view axis
    const a = (30 * Math.PI) / 180;
    return { eye: [1, 2, 3], forward: [0, 0, -1], up: [-Math.sin(a), Math.cos(a), 0] };
  };
  const rollOf = (m: ArrayLike<number>) => {
    // horizon roll: the right vector's elevation over the horizontal plane (forward level here)
    return Math.asin(m[1]!);
  };

  it('look with up sits in place with the exact orientation; leave rebuilds the orbit pose', async () => {
    const { lookFreeCamera } = await import('./scene-view');
    const { createFreeCamera, cameraToWorldFreeCamera, eyeFreeCamera } =
      await import('../camera/free-camera');
    const free = createFreeCamera();
    lookFreeCamera(free, { ...rolled30(), fovYDeg: 50 });
    expect(free.state.pilot).toBeTruthy();
    const m = cameraToWorldFreeCamera(free);
    expect(rollOf(m)).toBeCloseTo((30 * Math.PI) / 180, 9);
    expect(Array.from(eyeFreeCamera(free))).toEqual([1, 2, 3]);
    // a fov-only look keeps the pose
    lookFreeCamera(free, { fovYDeg: 45 });
    expect(free.state.pilot).toBeTruthy();
    lookFreeCamera(free, { leave: true, fovYDeg: 40 });
    expect(free.state.pilot).toBeNull();
    const e = eyeFreeCamera(free);
    for (let k = 0; k < 3; k++) expect(e[k]).toBeCloseTo([1, 2, 3][k]!, 9);
  });

  it('pitch-only keeps the right vector exactly; yaw-only keeps the up vector exactly; moves are local', async () => {
    const { lookFreeCamera } = await import('./scene-view');
    const { applyFreeCameraInput } = await import('./input');
    const { createFreeCamera, cameraToWorldFreeCamera } = await import('../camera/free-camera');
    const free = createFreeCamera();
    lookFreeCamera(free, rolled30());
    const m0 = Array.from(cameraToWorldFreeCamera(free));
    applyFreeCameraInput(
      free,
      { kind: 'drag', dx: 0, dy: 40, pan: false, viewHeight: 400 },
      () => {},
    );
    const m1 = cameraToWorldFreeCamera(free);
    for (let k = 0; k < 3; k++) expect(m1[k]).toBeCloseTo(m0[k]!, 12); // right
    expect(m1[9]).not.toBeCloseTo(m0[9]!, 3); // forward moved
    applyFreeCameraInput(
      free,
      { kind: 'drag', dx: 25, dy: 0, pan: false, viewHeight: 400 },
      () => {},
    );
    const m2 = cameraToWorldFreeCamera(free);
    for (let k = 4; k < 7; k++) expect(m2[k]).toBeCloseTo(m1[k]!, 12); // up
    // W moves along the camera's own forward, D along its right
    const before = [m2[12]!, m2[13]!, m2[14]!];
    applyFreeCameraInput(free, { kind: 'cameraKey', dolly: 1 }, () => {});
    const m3 = cameraToWorldFreeCamera(free);
    for (let k = 0; k < 3; k++) expect(m3[12 + k]! - before[k]!).toBeCloseTo(-m2[8 + k]!, 9);
    expect(applyFreeCameraInput(free, { kind: 'cameraKey', reframe: true }, () => {})).toBe(true);
  });

  it('many gestures stay orthonormal, never NaN, no clamp (full loop over the pole)', async () => {
    const { createFreeCamera, cameraToWorldFreeCamera, pilotPose } =
      await import('../camera/free-camera');
    const { applyFreeCameraInput } = await import('./input');
    const free = createFreeCamera();
    free.state.pilot = pilotPose([0, 0, 0], [0, 0, -1], [0, 1, 0]);
    for (let i = 0; i < 2000; i++)
      applyFreeCameraInput(
        free,
        { kind: 'drag', dx: 3, dy: -7, pan: false, viewHeight: 400 },
        () => {},
      );
    const m = cameraToWorldFreeCamera(free);
    expect(Array.from(m).every(Number.isFinite)).toBe(true);
    expect(Math.hypot(m[0]!, m[1]!, m[2]!)).toBeCloseTo(1, 9);
    const dotRU = m[0]! * m[4]! + m[1]! * m[5]! + m[2]! * m[6]!;
    expect(dotRU).toBeCloseTo(0, 9);
  });

  it('RMB drag looks (pan + right), Shift drag moves in the right / up plane', async () => {
    const { createFreeCamera, cameraToWorldFreeCamera, pilotPose } =
      await import('../camera/free-camera');
    const { applyFreeCameraInput } = await import('./input');
    const free = createFreeCamera();
    free.state.pilot = pilotPose([0, 0, 0], [0, 0, -1], [0, 1, 0]);
    const drag = (extra: object) =>
      applyFreeCameraInput(
        free,
        { kind: 'drag', dx: 50, dy: 0, pan: true, viewHeight: 400, ...extra } as never,
        () => {},
      );
    drag({ right: true }); // look: turned right, did not move
    const m = cameraToWorldFreeCamera(free);
    expect(m[12]).toBe(0);
    expect(m[8]).toBeLessThan(-0.1); // forward (-back) swings to +x: looking right
    const e0 = [m[12]!, m[13]!, m[14]!];
    drag({}); // Shift drag: moves, orientation untouched
    const m2 = cameraToWorldFreeCamera(free);
    expect(Array.from(m2).slice(0, 11)).toEqual(Array.from(m).slice(0, 11));
    expect(Math.hypot(m2[12]! - e0[0]!, m2[13]! - e0[1]!, m2[14]! - e0[2]!)).toBeGreaterThan(0.1);
  });

  it('a straight-down light stays (nearly) straight down after a small yaw', async () => {
    const { createFreeCamera, cameraToWorldFreeCamera, pilotPose } =
      await import('../camera/free-camera');
    const { applyFreeCameraInput } = await import('./input');
    const free = createFreeCamera();
    // light aimed down: forward -Y, up = +Z... (rotationFromZ style pose)
    free.state.pilot = pilotPose([0, 3, 0], [0, -1, 0], [0, 0, 1]);
    applyFreeCameraInput(
      free,
      { kind: 'drag', dx: 5, dy: 0, pan: false, viewHeight: 400 },
      () => {},
    );
    const m = cameraToWorldFreeCamera(free);
    // dx 5 px = 0.02 rad: the forward moved by that much, not levelled to 85 deg
    expect(-m[9]!).toBeCloseTo(-Math.cos(0.02), 6);
    expect(m[13]).toBeCloseTo(3, 12);
  });
});

describe('RF02 frame camera', () => {
  it('carries the editor batch the frame shows', async () => {
    const { sceneFrameCamera } = await import('./scene-view');
    const cam = sceneCameraFrame(createFreeCamera(), gameFrame(createCameraRig(), 64, 64), 64, 64);
    expect(sceneFrameCamera(cam).docSeq).toBeUndefined();
    expect(sceneFrameCamera(cam, undefined, null).docSeq).toBeUndefined();
    expect(sceneFrameCamera(cam, undefined, 7).docSeq).toBe(7);
    expect(sceneFrameCamera(cam, undefined, 0).docSeq).toBe(0);
  });
});
