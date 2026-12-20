import { describe, expect, it } from 'vitest';
import { legacyDefaultScene } from '@render-riff/scene/src/fixtures-v1';
import {
  findComponent,
  componentList,
  createScriptRunner,
  defaultScene,
  DEFAULT_ENTITY_IDS,
  effectiveScriptRunner,
  execScriptRunner,
  iphoneInput,
  IPHONE_MODULE,
  moduleRegistry,
  setIphoneSource,
  setModuleEnabled,
  ORBIT_PARAM_IDS,
  restartScriptRunner,
  setPlayingScriptRunner,
  type Entity,
  type Scene,
  type ScriptRunner,
} from '@render-riff/scene';
import { appSceneRegistry } from '../../scene/app-registry';
import { smoothstep, type CaptureView } from './camera-rig';
import { perspectiveFov } from './conventions';
import { lookAtCameraToWorld, mat4, type Mat4 } from './mat4';
import {
  createSceneCameras,
  DEFAULT_VIEW,
  liveOrbitParams,
  poseOf,
  restartSceneCameras,
  SELF_VIEW,
  syncSceneCameras,
  updateSceneCameras,
  type SceneCameras,
  type SceneCamerasFrame,
} from './scene-cameras';
import {
  roleDataOf,
  roleSpec,
  primaryAnd,
  roleSpecOf,
  rot,
  testEntity,
  withRole,
} from '@render-riff/scene/src/test-builders';

const PHONE: Mat4 = mat4([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.5, 1.4, 2, 1]);
const PHONE_PROJ = perspectiveFov(60, 16 / 9, 0.05, 100);

const capture = (o: Partial<CaptureView> = {}): CaptureView => ({
  pose: PHONE,
  proj: PHONE_PROJ,
  fresh: true,
  near: 0.05,
  far: 100,
  fit: { scale: [1, 1], translate: [0, 0] },
  captureCameraToWorld: PHONE,
  captureInvProj: [1, 1, 0, 0],
  hasCapture: true,
  ...o,
});

const params: Record<string, number> = {
  [ORBIT_PARAM_IDS.yaw]: 0,
  [ORBIT_PARAM_IDS.pitch]: 0,
  [ORBIT_PARAM_IDS.distance]: 4,
};
const frame = (o: Partial<SceneCamerasFrame> = {}): SceneCamerasFrame => ({
  capture: capture(),
  captureOn: true,
  dt: 1 / 60,
  aspect: 16 / 9,
  resolveParam: (id) => params[id],
  ...o,
});

// SA06: Orbit / Follow are core-module components run by the script runner (Play only), which
// writes their pose into the scene the cameras read. SC01: so does the iPhone module's
// IphoneCamera (the capture pose, from the app-wide `iphoneInput` the output feeds). The helpers
// below do what the output does per frame: feed the phone, run the runner on the authored scene,
// hand the cameras the effective one.
type Rig = {
  runner: ScriptRunner;
  scene: Scene;
  resolve: (id: string) => number | undefined;
};
const rigs = new WeakMap<SceneCameras, Rig>();
const rigOf = (s: SceneCameras): Rig => {
  let r = rigs.get(s);
  if (!r) {
    const rig: Rig = {
      runner: createScriptRunner({ resolveParam: (id) => rig.resolve(id) }),
      scene: defaultScene(),
      resolve: (id) => params[id],
    };
    rigs.set(s, (r = rig));
  }
  return r;
};

let revision = 0;
function sync(s: SceneCameras, scene: Scene): void {
  syncSceneCameras(
    s,
    { scene, runtime: { version: 7, entities: [] }, revision: ++revision, source: 'editor' },
    appSceneRegistry,
  );
}
function load(s: SceneCameras, scene: Scene): void {
  rigOf(s).scene = scene;
  sync(s, scene);
}
const restart = (s: SceneCameras) => {
  restartScriptRunner(rigOf(s).runner);
  restartSceneCameras(s);
};
/** `paused`: Edit (P404: the runner runs nothing, every camera at its authored pose). */
function step(s: SceneCameras, o: Partial<SceneCamerasFrame> & { paused?: boolean } = {}) {
  const { paused, ...rest } = o;
  const f = frame(rest);
  const rig = rigOf(s);
  rig.resolve = f.resolveParam;
  // the capture pose, as the output feeds the iPhone module (stage3-runtime iphoneFeed)
  const pose = f.capture.pose ? Array.from(f.capture.pose) : null;
  setIphoneSource(iphoneInput, () => ({ pose, state: pose ? 'tracking' : 'disconnected' }));
  setPlayingScriptRunner(rig.runner, !paused);
  if (!paused)
    execScriptRunner(rig.runner, rig.scene, { time: 0, dt: f.dt, steps: 0, fixedDt: 1 / 120 });
  sync(s, effectiveScriptRunner(rig.runner, rig.scene));
  return updateSceneCameras(s, f, appSceneRegistry);
}

const ids = DEFAULT_ENTITY_IDS;
const withLive = (scene: Scene, live: string | null): Scene => ({
  ...scene,
  entities: scene.entities.map((e) =>
    e.id === ids.mainCamera
      ? withRole(e, { ...roleSpecOf(e), data: { ...roleDataOf(e), live } })
      : e,
  ),
});
const edit = (scene: Scene, id: string, f: (e: Entity) => Entity): Scene => ({
  ...scene,
  entities: scene.entities.map((e) => (e.id === id ? f(e) : e)),
});
const pos = (m: Mat4) => [m[12]!, m[13]!, m[14]!];
/** The orbit camera's pose for yaw 0 / pitch 0 / distance 4 around the origin. */
const ORBIT_POSE = lookAtCameraToWorld([0, 0, 4], [0, 0, 0]);

/** A shot (Virtual Camera) at `t` looking down -Z, blend-in `blendIn` s (null = the Camera's). */
const shot = (id: string, t: [number, number, number], blendIn: number | null = 2): Entity =>
  testEntity({
    id,
    name: id,
    parent: null,
    transform: { t, r: rot(), s: [1, 1, 1] },
    role: 'virtualCamera',
    data: { enabled: true, fov: 50, near: 0.05, far: 100, blendIn },
    components: [],
  });
const plus = (scene: Scene, ...e: Entity[]): Scene => ({
  ...scene,
  entities: [...scene.entities, ...e],
});
const near = (a: number[], b: number[]) => {
  for (const [i, v] of a.entries()) expect(v).toBeCloseTo(b[i]!, 6);
};

describe('scene cameras: the Main Camera is the camera (C402)', () => {
  it('default scene: Live empty = the Main Camera own view, its Orbit drives it, its lens', () => {
    const s = createSceneCameras();
    load(s, defaultScene());
    const r = step(s);
    expect(s.live).toBeNull();
    expect(s.blend.to).toBe(SELF_VIEW);
    expect(r.mode).toBe('free');
    expect(r.view.background).toBe(0);
    near(Array.from(r.view.cameraToWorld), Array.from(ORBIT_POSE));
    expect(Array.from(r.view.proj)).toEqual(Array.from(perspectiveFov(40, 16 / 9, 0.05, 100)));
    // the Game view mouse writes the Main Camera's Orbit params
    expect(liveOrbitParams(s)).toEqual({
      yaw: ORBIT_PARAM_IDS.yaw,
      pitch: ORBIT_PARAM_IDS.pitch,
      distance: ORBIT_PARAM_IDS.distance,
    });
  });

  it('Orbit without a target pivots on the world origin; the authored transform is the base without it (C403)', () => {
    const s = createSceneCameras();
    const moved = (sc: Scene) =>
      edit(sc, ids.mainCamera, (e) => ({ ...e, transform: { ...e.transform, t: [1, 2, 3] } }));
    load(s, moved(defaultScene()));
    // Q90: moving the Orbit-driven actor's authored transform changes nothing in the Game view
    near(pos(step(s).view.cameraToWorld), [0, 0, 4]);
    near(Array.from(step(s).view.cameraToWorld), Array.from(ORBIT_POSE));
    // without the Orbit: exactly the authored pose; the lens is the Main Camera's
    const plain = createSceneCameras();
    load(
      plain,
      edit(moved(defaultScene()), ids.mainCamera, (e) =>
        withRole(
          { ...e, components: [] },
          { ...roleSpecOf(e), data: { ...roleDataOf(e), fov: 60, near: 0.5, far: 20 } },
        ),
      ),
    );
    const r = step(plain);
    expect(pos(r.view.cameraToWorld)).toEqual([1, 2, 3]);
    expect(r.view.near).toBe(0.5);
    expect(Array.from(r.view.proj)).toEqual(Array.from(perspectiveFov(60, 16 / 9, 0.5, 20)));
    // no Camera actor at all: the fixed default view
    const none = createSceneCameras();
    load(none, { version: 7, entities: [] });
    step(none);
    expect(none.blend.to).toBe(DEFAULT_VIEW);
  });

  it('Live = a shot: blends over its blend-in; clearing Live blends back over the Camera blend', () => {
    const s = createSceneCameras();
    const base = plus(defaultScene(), shot('shot', [0, 5, 0], 2));
    load(s, base);
    step(s);
    load(s, withLive(base, 'shot'));
    step(s, { dt: 1 });
    expect(s.live).toBe('shot');
    expect(s.blend.w).toBeCloseTo(0.5, 9);
    expect(liveOrbitParams(s)).toBeNull(); // the shot has no Orbit: the mouse does nothing
    step(s, { dt: 1 });
    near(pos(step(s).view.cameraToWorld), [0, 5, 0]);
    load(s, base); // Live cleared
    const r = step(s, { dt: 0.5 });
    expect(s.live).toBeNull();
    expect(s.blend.to).toBe(SELF_VIEW);
    expect(s.blend.w).toBeCloseTo(0.5, 9); // the Main Camera's blend: 1 s
    expect(r.view.cameraToWorld[13]).toBeGreaterThan(0);
    near(pos(step(s, { dt: 0.5 }).view.cameraToWorld), pos(ORBIT_POSE));
    // cleared mid-way: reverses at the Main Camera's rate
    load(s, withLive(base, 'shot'));
    step(s, { dt: 1 });
    load(s, base);
    step(s, { dt: 0.25 });
    expect(s.blend.w).toBeCloseTo(1 - 0.5 + 0.25, 9);
  });

  it('an unusable Live (disabled, unknown) = the Main Camera own view, not another shot', () => {
    for (const scene of [
      withLive(plus(defaultScene(), shot('a', [0, 1, 0]), shot('b', [0, 2, 0])), 'missing'),
      withLive(
        plus(
          defaultScene(),
          shot('a', [0, 1, 0]),
          withRole(
            shot('b', [0, 2, 0]),
            roleSpec('virtualCamera', undefined, {
              enabled: false,
              fov: 40,
              near: 0.05,
              far: 100,
              blendIn: null,
            }),
          ),
        ),
        'b',
      ),
    ]) {
      const s = createSceneCameras();
      load(s, scene);
      const r = step(s);
      expect(s.blend.to).toBe(SELF_VIEW);
      expect(s.live).toBeNull();
      near(pos(r.view.cameraToWorld), pos(ORBIT_POSE));
    }
  });

  it('a shot that becomes unusable: blends back to the Main Camera over the Camera blend (1 s)', () => {
    const s = createSceneCameras();
    const base = withLive(plus(defaultScene(), shot('shot', [0, 5, 0], 0)), 'shot');
    load(s, base);
    step(s);
    expect(s.live).toBe('shot');
    load(
      s,
      edit(base, 'shot', (e) =>
        withRole(e, { ...roleSpecOf(e), data: { ...roleDataOf(e), enabled: false } }),
      ),
    );
    step(s, { dt: 0.5 });
    expect(s.blend.to).toBe(SELF_VIEW);
    expect(s.blend.w).toBeCloseTo(0.5, 9);
  });
});

describe('scene cameras: iPhone Camera shots (C401 / C402)', () => {
  // S401: `legacyDefaultScene()` is the pre-S401 default (iPhone Source + iPhone Camera, Main
  // Camera live on the phone, an Orbit Camera, the Main Camera without Orbit at the origin).
  it('a fresh capture: the Main Camera shows the iPhone Camera (composited)', () => {
    const s = createSceneCameras();
    load(s, legacyDefaultScene());
    const r = step(s);
    expect(s.live).toBe(ids.iphoneCamera);
    expect(r.mode).toBe('phone');
    // SC01: the pose is the iPhone module's write, through the scene's float32 world matrices
    near(Array.from(r.view.cameraToWorld), Array.from(PHONE));
    expect(r.view.proj).toBe(PHONE_PROJ);
    expect(r.view.background).toBe(1);
  });

  it('the iPhone module disabled: the iPhone Camera is not usable (no frustum view), no crash', () => {
    const s = createSceneCameras();
    load(s, legacyDefaultScene());
    setModuleEnabled(moduleRegistry, IPHONE_MODULE, false);
    try {
      const r = step(s, { captureDriving: false });
      expect(s.blend.to).toBe(SELF_VIEW);
      expect(s.live).toBeNull();
      expect(r.view.background).toBe(0);
      expect(s.views.has(ids.iphoneCamera)).toBe(false);
      // nothing posed it: the authored pose
      expect(pos(poseOf(s, ids.iphoneCamera)!)).toEqual([0, 0, 0]);
    } finally {
      setModuleEnabled(moduleRegistry, IPHONE_MODULE, true);
    }
    // absent flag = the app-wide registry's state (enabled again): usable
    step(s);
    expect(s.blend.to).toBe(ids.iphoneCamera);
  });

  it('no pose yet: the Main Camera own view at once (C402: not the Orbit Camera), no background', () => {
    const s = createSceneCameras();
    load(s, legacyDefaultScene());
    const r = step(s, { capture: capture({ pose: null, proj: null, fresh: false }) });
    expect(s.blend.to).toBe(SELF_VIEW);
    expect(s.live).toBeNull();
    expect(r.mode).toBe('free');
    expect(r.view.background).toBe(0);
    expect(pos(r.view.cameraToWorld)).toEqual([0, 0, 0]);
  });

  it('the first pose blends in over the iPhone Camera blend-in (0.5 s), background with it', () => {
    const s = createSceneCameras();
    load(s, legacyDefaultScene());
    step(s, { capture: capture({ pose: null, proj: null, fresh: false }) });
    const half = step(s, { dt: 0.25 });
    expect(s.live).toBe(ids.iphoneCamera);
    expect(half.view.background).toBeCloseTo(smoothstep(0.5), 9);
    expect(half.mode).toBe('phone');
    expect(step(s, { dt: 0.25 }).view.background).toBe(1);
  });

  it('capture off / stale / disabled iPhone Camera: back to the Main Camera over its blend (1 s)', () => {
    const scene = withLive(defaultScene(), ids.iphoneCamera);
    const phoneScene = {
      ...scene,
      entities: [
        ...scene.entities,
        ...legacyDefaultScene().entities.filter(
          (e) => e.id === ids.iphoneCamera || e.id === ids.captureSource,
        ),
      ],
    };
    for (const f of [
      { captureOn: false },
      { capture: capture({ fresh: false }) },
    ] as Partial<SceneCamerasFrame>[]) {
      const s = createSceneCameras();
      load(s, phoneScene);
      step(s);
      expect(s.live).toBe(ids.iphoneCamera);
      const r1 = step(s, { ...f, dt: 0.5 });
      expect(s.blend.to).toBe(SELF_VIEW);
      expect(r1.view.background).toBeCloseTo(1 - smoothstep(0.5), 9);
      const r2 = step(s, { ...f, dt: 0.5 });
      expect(r2.view.background).toBe(0);
      near(pos(r2.view.cameraToWorld), pos(ORBIT_POSE));
    }
    const s = createSceneCameras();
    load(
      s,
      edit(phoneScene, ids.iphoneCamera, (e) =>
        withRole(e, { ...roleSpecOf(e), data: { ...roleDataOf(e), enabled: false } }),
      ),
    );
    step(s);
    expect(s.blend.to).toBe(SELF_VIEW);
  });

  it('Live = Orbit: blends 2 s; back to the phone mid-way reverses at the phone rate', () => {
    const s = createSceneCameras();
    load(s, legacyDefaultScene());
    step(s);
    load(s, withLive(legacyDefaultScene(), ids.orbitCamera));
    step(s, { dt: 1 });
    expect(s.blend.w).toBeCloseTo(0.5, 9);
    load(s, legacyDefaultScene()); // live back on the iPhone Camera
    step(s, { dt: 0.1 });
    // reversed: weight 1 - 0.5 = 0.5, then + 0.1 / 0.5
    expect(s.blend.w).toBeCloseTo(0.5 + 0.1 / 0.5, 9);
    expect(s.live).toBe(ids.iphoneCamera);
    step(s, { dt: 1 });
    expect(s.blend.w).toBe(1);
    expect(s.blend.from).toBeNull();
  });

  it('a Main Camera that Follows the iPhone Camera composites (background 1) in its own view', () => {
    const s = createSceneCameras();
    const scene = edit(withLive(legacyDefaultScene(), null), ids.mainCamera, (e) => ({
      ...e,
      components: primaryAnd(
        e,
        componentList(['follow', { target: ids.iphoneCamera, positionLag: 0, rotationLag: 0 }]),
      ),
    }));
    load(s, scene);
    const r = step(s);
    expect(s.blend.to).toBe(SELF_VIEW);
    // the pose now travels through the scene's float32 world matrices (SA06)
    near(pos(r.view.cameraToWorld), [0.5, 1.4, 2]);
    expect(r.view.background).toBe(1);
    expect(r.mode).toBe('phone');
  });
});

describe('scene cameras: Orbit / Follow runtime poses (C401)', () => {
  it('Orbit reads its params; lag smooths towards the new value', () => {
    const s = createSceneCameras();
    const scene = edit(withLive(legacyDefaultScene(), ids.orbitCamera), ids.orbitCamera, (e) => ({
      ...e,
      components: primaryAnd(
        e,
        componentList(['orbit', { ...findComponent(e, 'orbit')!.data, lag: 1 }]),
      ),
    }));
    load(s, scene);
    step(s, { captureOn: false });
    const local = { ...params };
    const r = step(s, {
      captureOn: false,
      dt: 1,
      resolveParam: (id) => (id.endsWith('Distance') ? 8 : local[id]),
    });
    const d = Math.hypot(...pos(r.view.cameraToWorld));
    expect(d).toBeCloseTo(4 + 4 * (1 - Math.exp(-1)), 6);
    expect(liveOrbitParams(s)).toEqual({
      yaw: ORBIT_PARAM_IDS.yaw,
      pitch: ORBIT_PARAM_IDS.pitch,
      distance: ORBIT_PARAM_IDS.distance,
    });
  });

  it('Follow takes the target pose x its own offset; on the iPhone Camera it composites', () => {
    const s = createSceneCameras();
    const follower: Entity = testEntity({
      id: 'f',
      name: 'Follower',
      parent: null,
      transform: { t: [0, 0, 1], r: rot(), s: [1, 1, 1] },
      role: 'virtualCamera',
      data: { enabled: true, fov: 50, near: 0.05, far: 100, blendIn: 0 },
      components: componentList([
        'follow',
        { target: ids.iphoneCamera, positionLag: 0, rotationLag: 0 },
      ]),
    });
    const scene = withLive(
      { ...legacyDefaultScene(), entities: [...legacyDefaultScene().entities, follower] },
      'f',
    );
    load(s, scene);
    const r = step(s);
    expect(s.live).toBe('f');
    near(pos(r.view.cameraToWorld), [0.5, 1.4, 3]);
    expect(r.view.background).toBe(1);
    expect(r.mode).toBe('phone');
  });
});

describe('scene cameras: Restart (C403)', () => {
  it('forgets the lag / blend state: the next frame snaps like the first frame after a start', () => {
    const s = createSceneCameras();
    const lagged = edit(defaultScene(), ids.mainCamera, (e) => ({
      ...e,
      components: primaryAnd(
        e,
        componentList(['orbit', { ...findComponent(e, 'orbit')!.data, lag: 1 }]),
      ),
    }));
    const base = plus(lagged, shot('shot', [0, 5, 0], 2));
    load(s, base);
    step(s);
    const far = { resolveParam: (id: string) => (id.endsWith('Distance') ? 8 : params[id]) };
    step(s, { dt: 1, ...far }); // the lag is half-way to 8
    load(s, withLive(base, 'shot'));
    step(s, { dt: 0.5 }); // blending to the shot
    expect(s.blend.w).toBeLessThan(1);
    load(s, base); // Live cleared again: blending back
    step(s, { dt: 0.1 });
    expect(s.blend.w).toBeLessThan(1);
    restart(s);
    const r = step(s, { dt: 1 / 60, ...far });
    // no blend in flight, the Orbit at its target value at once (no lag from the old state)
    expect(s.blend.w).toBe(1);
    expect(Math.hypot(...pos(r.view.cameraToWorld))).toBeCloseTo(8, 6);
  });
});

describe('scene cameras: Edit pauses behaviours (P404)', () => {
  it('paused: Orbit / Follow / iPhone Camera sit at their authored pose; resumed: they drive again', () => {
    const s = createSceneCameras();
    const authoredAt = edit(defaultScene(), ids.mainCamera, (e) => ({
      ...e,
      transform: { ...e.transform, t: [1, 2, 3] },
    }));
    load(s, authoredAt);
    const paused = step(s, { paused: true });
    expect(pos(paused.view.cameraToWorld)).toEqual([1, 2, 3]);
    // the Game view input still writes the Orbit params (they take effect when Play starts)
    expect(liveOrbitParams(s)?.yaw).toBe(ORBIT_PARAM_IDS.yaw);
    near(Array.from(step(s).view.cameraToWorld), Array.from(ORBIT_POSE));
    // the iPhone Camera (capture-driven) and a Follow at the authored pose too
    const legacy = createSceneCameras();
    const phone = withLive(legacyDefaultScene(), ids.iphoneCamera);
    load(legacy, phone);
    const pv = step(legacy, { paused: true });
    expect(pos(pv.view.cameraToWorld)).toEqual([0, 0, 0]); // the iPhone Camera's authored pose
    near(pos(step(legacy).view.cameraToWorld), [0.5, 1.4, 2]); // the capture pose
  });
});
