/**
 * A401 test fixtures: scene state as version 1 wrote it (before actors). `DEFAULT_SCENE_V1` is
 * what `defaultScene()` returned up to T416 (every new sketch folder's `scenes/main.scene.json`).
 * Used by the migration tests here and by the desktop app's e2e (a v1 file on disk).
 */
import { IPHONE_CAMERA_ACTOR } from './cameras';
import {
  defaultCameraData,
  defaultCameraEntities,
  defaultScene,
  DEFAULT_ENTITY_IDS,
  defaultIphoneCameraData,
  DEFAULT_SUN_FROM,
  IPHONE_SOURCE_ACTOR,
  identityTransform,
  rotationFromZ,
} from './defaults';
import type { Scene } from './types';

/**
 * What `defaultScene()` returned up to S401 (the iPhone Source and iPhone Camera in it, Main
 * Camera live on the iPhone Camera): an old scene file migrates to exactly this, and S401 adds
 * the iPhone to a new scene through Add > Input > iPhone instead.
 */
export function legacyDefaultScene(): Scene {
  const s = defaultScene();
  const at = (id: string) => s.entities.findIndex((e) => e.id === id);
  const [main, iphone] = defaultCameraEntities();
  const out = s.entities.slice();
  out.splice(at(DEFAULT_ENTITY_IDS.grid) + 1, 0, {
    id: DEFAULT_ENTITY_IDS.captureSource,
    name: 'Capture Source',
    parent: null,
    transform: identityTransform(),
    actor: { type: IPHONE_SOURCE_ACTOR, data: { enabled: true } },
    components: {},
  });
  const m = out.findIndex((e) => e.id === DEFAULT_ENTITY_IDS.mainCamera);
  out[m] = {
    ...main!,
    actor: { type: main!.actor.type, data: defaultCameraData(DEFAULT_ENTITY_IDS.iphoneCamera) },
  };
  out.splice(m + 1, 0, {
    ...iphone!,
    actor: { type: IPHONE_CAMERA_ACTOR, data: defaultIphoneCameraData() },
  });
  return { ...s, entities: out };
}

const identity = () => ({ t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] });

export const DEFAULT_SCENE_V1 = {
  version: 1,
  entities: [
    {
      id: 'particles',
      name: 'Particles',
      parent: null,
      transform: identity(),
      components: { vfxLane: { lane: 'free-particles', enabled: true } },
    },
    {
      id: 'grid',
      name: 'Grid',
      parent: null,
      transform: identity(),
      components: { grid: { enabled: true } },
    },
    {
      id: 'capture-source',
      name: 'Capture Source',
      parent: null,
      transform: identity(),
      components: { captureSource: { enabled: true } },
    },
    {
      id: 'sun',
      name: 'Directional Light',
      parent: null,
      transform: { t: [0, 3, 0], r: rotationFromZ(DEFAULT_SUN_FROM), s: [1, 1, 1] },
      components: {
        light: { kind: 'directional', color: [1, 1, 1], intensity: 3, castShadows: true },
      },
    },
  ],
} as const;

/** One of each v1 shape: cube, point light (param intensity), SDF, group with a child, camera. */
export const MIXED_SCENE_V1 = {
  version: 1,
  entities: [
    {
      id: 'group',
      name: 'Group',
      parent: null,
      transform: { t: [1, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
      components: {},
      source: 'prefab:x',
    },
    {
      id: 'cube',
      name: 'Cube',
      parent: 'group',
      transform: { t: [0, 1, 0], r: [0, 0, 0, 1], s: [2, 2, 2] },
      components: { mesh: { primitive: 'cube', color: [1, 0, 0] } },
    },
    {
      id: 'lamp',
      name: 'Point Light',
      parent: null,
      transform: { t: [0, 2, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
      components: { light: { kind: 'point', color: [1, 0.5, 0], intensity: { param: 'a.b' } } },
    },
    {
      id: 'blob',
      name: 'SDF Object',
      parent: null,
      transform: identity(),
      components: {
        sdf: {
          map: 'sphere.glsl',
          size: [0.5, 0.5, 0.5],
          color: [0.85, 0.55, 0.3],
          enabled: false,
        },
      },
    },
    {
      id: 'cam',
      name: 'Camera',
      parent: null,
      transform: identity(),
      components: {
        camera: { fov: 1, near: 0.1, far: 100, role: 'game' },
        output: { camera: 'cam', resolution: '1080p', scale: 1 },
      },
    },
    {
      // two actor-like components: the cube stays the actor, the light becomes a child
      id: 'lit-cube',
      name: 'Lit Cube',
      parent: null,
      transform: { t: [3, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
      components: {
        mesh: { primitive: 'cube', color: [0, 1, 0] },
        light: { kind: 'point', color: [1, 1, 1], intensity: 2 },
      },
    },
  ],
} as const;
