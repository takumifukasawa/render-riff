import { describe, expect, it } from 'vitest';
import { asV5Entity, DEFAULT_SCENE_V1, legacyDefaultScene, MIXED_SCENE_V1 } from './fixtures-v1';
import {
  CAMERA_ACTOR,
  cameraWarnings,
  captureDriven,
  createCoreRegistry,
  defaultScene,
  DEFAULT_ENTITY_IDS,
  findPreset,
  IPHONE_CAMERA_ACTOR,
  liveLockNote,
  liveShotOf,
  mainCamera,
  migrateScene,
  nextLive,
  ORBIT_PARAM_IDS,
  parseSceneFile,
  presetEntity,
  presetGroups,
  readScene,
  registerComponentType,
  sceneCameraList,
  serializeSceneFile,
  validateScene,
  VIRTUAL_CAMERA_ACTOR,
  componentList,
  findComponent,
  type Entity,
  type JsonObject,
  type Scene,
  type SceneRegistry,
  LEGACY_VFX_LANES,
} from './index';
import {
  roleDataOf,
  roleSpec,
  roleSpecOf,
  rot,
  testEntity,
  type RoleSpec,
  withRole,
} from './test-builders';

/** Core + a stand-in for the iPhone extension's camera (camera kind `capture`, driven). */
function registry(): SceneRegistry {
  const r = createCoreRegistry();
  registerComponentType(r, {
    id: IPHONE_CAMERA_ACTOR,
    label: 'iPhone Camera',
    icon: 'iphone-camera',
    owner: 'iphone',
    addable: true,
    primary: true,
    camera: 'capture',
    driven: 'capture',
    defaultData: () => ({ enabled: true, blendIn: 0.5 }),
  });
  return r;
}

const ent = (
  id: string,
  actor: RoleSpec,
  // components as a `{type: data}` map, made a list with ids `c-<type>` (SA01)
  o: Partial<Pick<Entity, 'parent' | 'name'>> & { components?: Record<string, JsonObject> } = {},
): Entity =>
  testEntity({
    id,
    name: o.name ?? id,
    parent: o.parent ?? null,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: actor,
    components: componentList(...Object.entries(o.components ?? {})),
  });
const scene = (...entities: Entity[]): Scene => ({ version: 8, entities });
const vcam = (id: string, o: Parameters<typeof ent>[2] = {}, data: object = {}) =>
  ent(
    id,
    {
      type: VIRTUAL_CAMERA_ACTOR,
      data: { enabled: true, fov: 40, near: 0.05, far: 100, blendIn: null, ...data },
    },
    o,
  );
const cam = (live: string | null) =>
  ent('main', {
    type: CAMERA_ACTOR,
    data: { live, blend: 1, fov: 40, near: 0.05, far: 100 },
  });
const phone = (id = 'phone') =>
  ent(id, { type: IPHONE_CAMERA_ACTOR, data: { enabled: true, blendIn: 0.5 } });

describe('camera types (C401)', () => {
  it('core registers Camera, Virtual Camera, Orbit, Follow; Add presets in group Camera', () => {
    const r = createCoreRegistry();
    expect(r.components.get(CAMERA_ACTOR)).toMatchObject({
      label: 'Camera',
      owner: 'core',
      primary: true,
    });
    expect(r.components.get(CAMERA_ACTOR)!.camera).toBeUndefined();
    expect(r.components.get(VIRTUAL_CAMERA_ACTOR)).toMatchObject({ camera: 'virtual' });
    expect(
      [...r.components.values()].filter((c) => !c.primary).map((c) => [c.id, c.addable]),
    ).toEqual([
      ['orbit', true],
      ['follow', true],
      ['timelineDirector', true],
      ['output', false],
    ]);
    const g = presetGroups(r).find((x) => x.group === 'Camera')!;
    expect(g.presets.map((p) => p.id)).toEqual(['camera', 'virtual-camera', 'orbit-camera']);
    const orbit = presetEntity(r, findPreset(r, 'orbit-camera')!, 'o', 'Orbit Camera', null);
    expect(roleSpecOf(orbit)).toMatchObject({ type: VIRTUAL_CAMERA_ACTOR, data: { blendIn: 2 } });
    expect(findComponent(orbit, 'orbit')?.data).toEqual({
      target: null,
      distance: { param: ORBIT_PARAM_IDS.distance },
      yaw: { param: ORBIT_PARAM_IDS.yaw },
      pitch: { param: ORBIT_PARAM_IDS.pitch },
      lag: 0,
    });
    for (const id of ['camera', 'virtual-camera', 'orbit-camera'])
      expect(validateScene(scene(presetEntity(r, findPreset(r, id)!, 'x', 'X', null)), r).ok).toBe(
        true,
      );
  });

  it('validates the camera data and the components', () => {
    const r = createCoreRegistry();
    const bad = (e: Entity) => validateScene(scene(e), r);
    expect(bad(cam('x')).ok).toBe(true);
    expect(bad(withRole(cam(null), roleSpec('camera', undefined, { live: 3 }))).ok).toBe(false);
    expect(bad(vcam('v', {}, { fov: 180 })).ok).toBe(false);
    expect(bad(vcam('v', {}, { near: 0 })).ok).toBe(false);
    expect(bad(vcam('v', {}, { far: 0.01 })).ok).toBe(false);
    expect(bad(vcam('v', {}, { blendIn: -1 })).ok).toBe(false);
    const orbit = {
      target: null,
      distance: 4,
      yaw: { param: 'camera.orbitYaw' },
      pitch: 0,
      lag: 0,
    };
    expect(bad(vcam('v', { components: { orbit } })).ok).toBe(true);
    expect(bad(vcam('v', { components: { orbit: { ...orbit, lag: -1 } } })).ok).toBe(false);
    expect(bad(vcam('v', { components: { orbit: { ...orbit, yaw: 'x' } } })).ok).toBe(false);
    const follow = { target: 'main', positionLag: 0, rotationLag: 0.2 };
    expect(bad(vcam('v', { components: { follow } })).ok).toBe(true);
    expect(bad(vcam('v', { components: { follow: { ...follow, target: 1 } } })).ok).toBe(false);
  });

  it('the default scene (C402): Main Camera with Orbit, Live empty, no virtual camera', () => {
    const r = registry();
    const s = defaultScene();
    expect(validateScene(s, r).ok).toBe(true);
    const { cameras, virtuals } = sceneCameraList(s, r);
    expect(cameras.map((e) => e.id)).toEqual([DEFAULT_ENTITY_IDS.mainCamera]);
    expect(roleDataOf(cameras[0]!)['live']).toBeNull();
    expect(cameras[0]!.components.map((c) => c.type)).toEqual([CAMERA_ACTOR, 'orbit']);
    expect(virtuals).toEqual([]);
  });
});

describe('live choice (C401 commands)', () => {
  it('lists virtual cameras in hierarchy order (depth-first), the first Camera renders', () => {
    const r = registry();
    const s = scene(
      vcam('b'),
      cam('a'),
      vcam('a', { parent: 'grp' }),
      ent('grp', roleSpec('empty', undefined, {})),
    );
    // `a` is a child of `grp`, which comes after `b` and `main` at the root
    expect(sceneCameraList(s, r).virtuals.map((v) => v.entity.id)).toEqual(['b', 'a']);
    expect(mainCamera(s, r)!.id).toBe('main');
  });

  it('C402: next / previous cycle [none, enabled shots], wrap; by name or none; no change = undefined', () => {
    const r = registry();
    const off = vcam('off', {}, { enabled: false });
    const s = scene(cam('phone'), phone(), off, vcam('orbit', { name: 'Orbit Camera' }));
    expect(nextLive(s, r, { step: 1 })).toEqual({ camera: 'main', live: 'orbit' });
    expect(nextLive(s, r, { step: -1 })).toEqual({ camera: 'main', live: null });
    const s2 = scene(cam('orbit'), phone(), off, vcam('orbit', { name: 'Orbit Camera' }));
    expect(nextLive(s2, r, { step: 1 })).toEqual({ camera: 'main', live: null }); // wraps to none
    expect(nextLive(s2, r, { step: -1 })).toEqual({ camera: 'main', live: 'phone' });
    expect(nextLive(s2, r, { name: 'phone' })).toEqual({ camera: 'main', live: 'phone' });
    expect(nextLive(s2, r, { name: 'Orbit Camera' })).toBeUndefined(); // already live
    expect(nextLive(s2, r, { name: 'off' })).toEqual({ camera: 'main', live: 'off' });
    expect(nextLive(s2, r, { name: 'nope' })).toBeUndefined();
    expect(nextLive(s2, r, { name: 'none' })).toEqual({ camera: 'main', live: null });
    const none = scene(cam(null), phone(), vcam('orbit'));
    expect(nextLive(none, r, { step: 1 })!.live).toBe('phone');
    expect(nextLive(none, r, { step: -1 })!.live).toBe('orbit');
    expect(nextLive(none, r, { name: 'none' })).toBeUndefined(); // already none
    // an unknown / disabled live steps as if from none (it renders the Main Camera's own view)
    const stale = scene(cam('gone'), phone(), vcam('orbit'));
    expect(nextLive(stale, r, { step: 1 })!.live).toBe('phone');
    expect(nextLive(stale, r, { step: -1 })!.live).toBe('orbit');
    // only the Main Camera: nothing to cycle to
    expect(nextLive(scene(cam(null)), r, { step: 1 })).toBeUndefined();
    expect(nextLive(scene(phone()), r, { step: 1 })).toBeUndefined(); // no Camera actor
  });
});

describe('Live lock (C402)', () => {
  it('a usable shot named by Live locks the Main Camera only; empty / unknown / disabled do not', () => {
    const r = registry();
    const off = vcam('off', {}, { enabled: false });
    const shotScene = (live: string | null) =>
      scene(cam(live), phone(), off, vcam('orbit', { name: 'Orbit Camera' }));
    expect(liveLockNote(shotScene('orbit'), r, 'main')).toBe(
      'Live: Orbit Camera drives the camera',
    );
    expect(liveShotOf(shotScene('orbit'), r, 'main')!.id).toBe('orbit');
    expect(liveLockNote(shotScene('phone'), r, 'main')).toBe('Live: phone drives the camera');
    expect(liveLockNote(shotScene('orbit'), r, 'orbit')).toBeNull(); // the shot itself moves
    for (const live of [null, 'off', 'gone'])
      expect(liveLockNote(shotScene(live), r, 'main'), String(live)).toBeNull();
    // a second Camera actor does not render: never locked
    const two = scene(cam('orbit'), { ...cam('orbit'), id: 'cam2' }, vcam('orbit'));
    expect(liveLockNote(two, r, 'cam2')).toBeNull();
    // the Missing extension's shot: not a known camera, so the own view renders
    expect(liveLockNote(shotScene('phone'), createCoreRegistry(), 'main')).toBeNull();
  });
});

describe('composited cameras and warnings (C401)', () => {
  it('capture-driven = the iPhone Camera or a Follow chain to it (not through an Orbit)', () => {
    const r = registry();
    const follow = (target: string, lag = 0) => ({
      follow: { target, positionLag: lag, rotationLag: 0 },
    });
    const s = scene(
      phone(),
      vcam('f1', { components: follow('phone') }),
      vcam('f2', { components: follow('f1') }),
      vcam('orb', {
        components: {
          ...follow('phone'),
          orbit: { target: null, distance: 1, yaw: 0, pitch: 0, lag: 0 },
        },
      }),
      vcam('loop1', { components: follow('loop2') }),
      vcam('loop2', { components: follow('loop1') }),
      vcam('free'),
    );
    expect(
      ['phone', 'f1', 'f2', 'orb', 'loop1', 'free'].map((id) => captureDriven(s, r, id)),
    ).toEqual([true, true, true, false, false, false]);
  });

  it('warns on lag / lens of a composited Follow camera, and on movers on a driven camera', () => {
    const r = registry();
    const s = scene(
      {
        ...phone(),
        components: [
          ...phone().components,
          ...componentList(['orbit', { target: null, distance: 1, yaw: 0, pitch: 0, lag: 0 }]),
        ],
      },
      vcam('lag', {
        components: { follow: { target: 'phone', positionLag: 0.3, rotationLag: 0 } },
      }),
      vcam('rigid', {
        components: { follow: { target: 'phone', positionLag: 0, rotationLag: 0 } },
      }),
      vcam('free'),
    );
    expect(cameraWarnings(s, r, 'phone')).toEqual([
      'Orbit is ignored: the transform is driven by capture.',
    ]);
    expect(cameraWarnings(s, r, 'lag')).toEqual([
      'Follow lag > 0 on a composited camera: the 3D trails the real image.',
      "The lens is not the phone's: the 3D does not line up with the real image.",
    ]);
    expect(cameraWarnings(s, r, 'rigid')).toEqual([
      "The lens is not the phone's: the 3D does not line up with the real image.",
    ]);
    expect(cameraWarnings(s, r, 'free')).toEqual([]);
  });
});

describe('migration v2 -> v3 (C401)', () => {
  const v2 = (...entities: unknown[]) => ({ version: 2, entities });
  const empty = (id: string, components: object) => ({
    id,
    name: id,
    parent: null,
    transform: { t: [1, 2, 3], r: [0, 0, 0, 1], s: [1, 1, 1] },
    actor: { type: 'empty', data: {} },
    components,
  });

  it('the v1 and the A401 (v2) default scenes become exactly the pre-S401 default (iPhone kept, S401)', () => {
    expect(readScene(DEFAULT_SCENE_V1, registry())).toEqual({
      ok: true,
      scene: legacyDefaultScene(),
      migratedFrom: 1,
    });
    const a401 = {
      version: 2,
      entities: legacyDefaultScene().entities.slice(0, 4).map(asV5Entity),
    };
    const before = JSON.stringify(a401);
    expect(readScene(a401, registry())).toEqual({
      ok: true,
      scene: legacyDefaultScene(),
      migratedFrom: 2,
    });
    expect(JSON.stringify(a401)).toBe(before); // pure
  });

  it('a legacy game camera on an Empty becomes the Camera (lens in degrees), output stays', () => {
    const r = readScene(
      v2(
        empty('cam', {
          camera: { fov: Math.PI / 3, near: 0.1, far: 50, role: 'game' },
          output: { camera: 'cam', resolution: '1080p', scale: 1 },
        }),
      ),
      registry(),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const cam0 = r.scene.entities[0]!;
    expect(cam0.transform.t).toEqual([1, 2, 3]);
    expect(roleSpecOf(cam0).type).toBe(CAMERA_ACTOR);
    expect(roleDataOf(cam0)).toMatchObject({ near: 0.1, far: 50, blend: 1 });
    expect(roleDataOf(cam0)['fov']).toBeCloseTo(60, 9);
    expect(cam0.components.map((c) => c.type)).toEqual([CAMERA_ACTOR, 'output']);
    // no virtual camera in the file: the default iPhone + Orbit cameras come, live on the phone
    expect(roleDataOf(cam0)['live']).toBe(DEFAULT_ENTITY_IDS.iphoneCamera);
    expect(r.scene.entities.map((e) => e.id)).toEqual([
      'cam',
      DEFAULT_ENTITY_IDS.iphoneCamera,
      DEFAULT_ENTITY_IDS.orbitCamera,
      DEFAULT_ENTITY_IDS.postProcess, // P401 (v3 -> v4)
      ...LEGACY_VFX_LANES.map((l) => l.lane), // G1d (v7 -> v8)
    ]);
  });

  it('a scene camera becomes a Virtual Camera; on another actor it is split into a child', () => {
    const cube = {
      ...empty('cube', { camera: { fov: { param: 'a.b' }, near: 0.1, far: 9, role: 'scene' } }),
      actor: { type: 'mesh', sub: 'cube', data: { color: [1, 1, 1] } },
    };
    const r = readScene(v2(cube, { ...empty('main-camera', {}) }), registry());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const by = new Map(r.scene.entities.map((e) => [e.id, e]));
    expect(by.get('cube')!.components.map((c) => c.type)).toEqual(['mesh']);
    expect(by.get('cube-camera')).toMatchObject({ parent: 'cube' });
    expect(roleSpecOf(by.get('cube-camera'))).toMatchObject({
      type: VIRTUAL_CAMERA_ACTOR,
      data: { fov: 40, near: 0.1, far: 9 },
    });
    // no Camera in the file: a Main Camera with a free id (main-camera is taken), live null
    // (a virtual camera exists, so no default iPhone / Orbit cameras)
    expect(roleSpecOf(by.get('main-camera-2'))).toMatchObject({
      type: CAMERA_ACTOR,
      data: { live: null },
    });
    expect(by.has(DEFAULT_ENTITY_IDS.iphoneCamera)).toBe(false);
  });

  it('the v1 mixed fixture migrates through every step; files save as the current version', () => {
    const r = readScene(MIXED_SCENE_V1, registry());
    expect(r.ok && r.migratedFrom).toBe(1);
    if (!r.ok) return;
    expect(roleSpecOf(r.scene.entities.find((e) => e.id === 'cam')).type).toBe(CAMERA_ACTOR);
    const text = serializeSceneFile(r.scene);
    expect(JSON.parse(text)).toMatchObject({ version: 3, scene: { version: 8 } });
    expect(parseSceneFile(text)).toEqual({ ok: true, scene: r.scene });
    const s = defaultScene();
    expect(migrateScene(s)).toEqual({ ok: true, scene: s, from: 8 });
  });
});
