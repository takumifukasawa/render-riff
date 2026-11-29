/**
 * A401 test fixtures: scene state as version 1 wrote it (before actors). `DEFAULT_SCENE_V1` is
 * what `defaultScene()` returned up to T416 (every new sketch folder's `scenes/main.scene.json`).
 * Used by the migration tests here and by the desktop app's e2e (a v1 file on disk).
 */
import { DEFAULT_SUN_FROM, rotationFromZ } from './defaults';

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
