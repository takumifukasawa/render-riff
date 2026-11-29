import { describe, expect, it } from 'vitest';
import { legacyDefaultScene } from '@render-riff/scene/src/fixtures-v1';
import {
  defaultScene,
  DEFAULT_ENTITY_IDS,
  ORBIT_PARAM_IDS,
  type Entity,
  type Scene,
} from '@render-riff/scene';
import { appSceneRegistry } from '../../scene/app-registry';
import { smoothstep, type CaptureView } from './camera-rig';
import { perspectiveFov } from './conventions';
import { lookAtCameraToWorld, mat4, type Mat4 } from './mat4';
import {
  createSceneCameras,
  DEFAULT_VIEW,
  liveOrbitParams,
  SELF_VIEW,
  syncSceneCameras,
  updateSceneCameras,
  type SceneCameras,
  type SceneCamerasFrame,
} from './scene-cameras';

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

let revision = 0;
function load(s: SceneCameras, scene: Scene): void {
  syncSceneCameras(
    s,
    { scene, runtime: { version: 4, entities: [] }, revision: ++revision, source: 'editor' },
    appSceneRegistry,
  );
}
const step = (s: SceneCameras, f: Partial<SceneCamerasFrame> = {}) =>
  updateSceneCameras(s, frame(f), appSceneRegistry);

const ids = DEFAULT_ENTITY_IDS;
const withLive = (scene: Scene, live: string | null): Scene => ({
  ...scene,
  entities: scene.entities.map((e) =>
    e.id === ids.mainCamera ? { ...e, actor: { ...e.actor, data: { ...e.actor.data, live } } } : e,
  ),
});
const edit = (scene: Scene, id: string, f: (e: Entity) => Entity): Scene => ({
  ...scene,
  entities: scene.entities.map((e) => (e.id === id ? f(e) : e)),
});
const pos = (m: Mat4) => [m[12]!, m[13]!, m[14]!];
/** The orbit camera's pose for yaw 0 / pitch 0 / distance 4 around the origin. */
const ORBIT_POSE = lookAtCameraToWorld([0, 0, 4], [0, 0, 0]);

describe('scene cameras: live choice and fallback (C401)', () => {
  // S401: `legacyDefaultScene()` is the pre-S401 default (iPhone Source + iPhone Camera, Main
  // Camera live on the phone); `defaultScene()` has no iPhone and is live on the Orbit Camera.
  it('S401 default scene: the Main Camera is the Orbit Camera, even with a fresh capture', () => {
    const s = createSceneCameras();
    load(s, defaultScene());
    const r = step(s);
    expect(s.live).toBe(ids.orbitCamera);
    expect(r.mode).toBe('free');
    expect(r.view.background).toBe(0);
  });

  it('default scene with a fresh capture: the Main Camera shows the iPhone Camera (composited)', () => {
    const s = createSceneCameras();
    load(s, legacyDefaultScene());
    const r = step(s);
    expect(s.live).toBe(ids.iphoneCamera);
    expect(r.mode).toBe('phone');
    expect(Array.from(r.view.cameraToWorld)).toEqual(Array.from(PHONE));
    expect(r.view.proj).toBe(PHONE_PROJ);
    expect(r.view.background).toBe(1);
  });

  it('no pose yet: the first usable virtual camera (the Orbit Camera) at once, no background', () => {
    const s = createSceneCameras();
    load(s, legacyDefaultScene());
    const r = step(s, { capture: capture({ pose: null, proj: null, fresh: false }) });
    expect(s.live).toBe(ids.orbitCamera);
    expect(r.mode).toBe('free');
    expect(r.view.background).toBe(0);
    for (const [a, b] of pos(r.view.cameraToWorld).map((v, i) => [v, pos(ORBIT_POSE)[i]!]))
      expect(a).toBeCloseTo(b!, 9);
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

  it('capture off / stale / disabled iPhone Camera: falls back to the Orbit Camera over its 2 s', () => {
    for (const f of [
      { captureOn: false },
      { capture: capture({ fresh: false }) },
    ] as Partial<SceneCamerasFrame>[]) {
      const s = createSceneCameras();
      load(s, legacyDefaultScene());
      step(s);
      const r1 = step(s, { ...f, dt: 1 });
      expect(s.live).toBe(ids.orbitCamera);
      expect(r1.view.background).toBeCloseTo(1 - smoothstep(0.5), 9);
      const r2 = step(s, { ...f, dt: 1 });
      expect(r2.view.background).toBe(0);
      for (const [i, v] of pos(r2.view.cameraToWorld).entries())
        expect(v).toBeCloseTo(pos(ORBIT_POSE)[i]!, 9);
    }
    const s = createSceneCameras();
    load(
      s,
      edit(legacyDefaultScene(), ids.iphoneCamera, (e) => ({
        ...e,
        actor: { ...e.actor, data: { ...e.actor.data, enabled: false } },
      })),
    );
    step(s);
    expect(s.live).toBe(ids.orbitCamera);
  });

  it('no usable virtual camera: the Camera own transform + lens; no Camera: the default view', () => {
    const s = createSceneCameras();
    const scene = edit(
      edit(legacyDefaultScene(), ids.orbitCamera, (e) => ({
        ...e,
        actor: { ...e.actor, data: { ...e.actor.data, enabled: false } },
      })),
      ids.mainCamera,
      (e) => ({ ...e, transform: { ...e.transform, t: [1, 2, 3] } }),
    );
    load(s, scene);
    const r = step(s, { captureOn: false });
    expect(s.blend.to).toBe(SELF_VIEW);
    expect(s.live).toBeNull();
    expect(pos(r.view.cameraToWorld)).toEqual([1, 2, 3]);
    expect(Array.from(r.view.proj)).toEqual(Array.from(perspectiveFov(40, 16 / 9, 0.05, 100)));
    const none = createSceneCameras();
    load(none, { version: 4, entities: [] });
    step(none);
    expect(none.blend.to).toBe(DEFAULT_VIEW);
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

  it('a live in hierarchy order: a disabled live falls to the first usable one', () => {
    const s = createSceneCameras();
    const extra: Entity = {
      ...legacyDefaultScene().entities.find((e) => e.id === ids.orbitCamera)!,
      id: 'second',
      name: 'Second',
      components: {},
    };
    const scene = { ...legacyDefaultScene(), entities: [extra, ...legacyDefaultScene().entities] };
    load(s, withLive(scene, 'missing-id'));
    step(s, { captureOn: false });
    expect(s.live).toBe('second'); // first in hierarchy order
  });
});

describe('scene cameras: Orbit / Follow runtime poses (C401)', () => {
  it('Orbit reads its params; lag smooths towards the new value', () => {
    const s = createSceneCameras();
    const scene = edit(withLive(legacyDefaultScene(), ids.orbitCamera), ids.orbitCamera, (e) => ({
      ...e,
      components: { orbit: { ...e.components['orbit']!, lag: 1 } },
    }));
    load(s, scene);
    step(s, { captureOn: false });
    const local = { ...params };
    const r = updateSceneCameras(
      s,
      frame({
        captureOn: false,
        dt: 1,
        resolveParam: (id) => (id.endsWith('Distance') ? 8 : local[id]),
      }),
      appSceneRegistry,
    );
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
    const follower: Entity = {
      id: 'f',
      name: 'Follower',
      parent: null,
      transform: { t: [0, 0, 1], r: [0, 0, 0, 1], s: [1, 1, 1] },
      actor: {
        type: 'virtualCamera',
        data: { enabled: true, fov: 50, near: 0.05, far: 100, blendIn: 0 },
      },
      components: { follow: { target: ids.iphoneCamera, positionLag: 0, rotationLag: 0 } },
    };
    const scene = withLive(
      { ...legacyDefaultScene(), entities: [...legacyDefaultScene().entities, follower] },
      'f',
    );
    load(s, scene);
    const r = step(s);
    expect(s.live).toBe('f');
    expect(pos(r.view.cameraToWorld)).toEqual([0.5, 1.4, 3]);
    expect(r.view.background).toBe(1);
    expect(r.mode).toBe('phone');
  });
});
