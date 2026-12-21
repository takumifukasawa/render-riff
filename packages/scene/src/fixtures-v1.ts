/**
 * A401 test fixtures: scene state as version 1 wrote it (before actors). `DEFAULT_SCENE_V1` is
 * what `defaultScene()` returned up to T416 (every new sketch folder's `scenes/main.scene.json`).
 * Used by the migration tests here and by the desktop app's e2e (a v1 file on disk).
 */
import { LEGACY_VFX_LANES } from './vfx-instances';
import {
  defaultCameraEntities,
  defaultScene,
  DEFAULT_ENTITY_IDS,
  DEFAULT_SUN_FROM,
  IPHONE_SOURCE_ACTOR,
  identityTransform,
  quatFromZ,
} from './defaults';
import { roleOf } from './role';
import { eulerDegToQuat } from './rotation';
import type { Entity, Scene } from './types';

/**
 * V605 (decision 0024 C): `e` (a current entity) in the v6 shape: `transform.r` as the quaternion
 * of its Euler degrees. For migration tests that feed an older version built from today's defaults.
 */
export function asV6Entity(e: Entity): Record<string, unknown> {
  return { ...e, transform: { ...e.transform, r: eulerDegToQuat(e.transform.r) } };
}

/**
 * V604 (decision 0024 C): `e` (a current entity) in the v2..v5 shape (rotation as in v6): its primary component as
 * the actor `{type, sub?, data}` (the kind out of the data), an Empty as `{type: 'empty'}`. For
 * migration tests that feed an older version built from today's defaults.
 */
export function asV5Entity(e: Entity): Record<string, unknown> {
  const role = roleOf(e);
  const { components, ...rest } = asV6Entity(e) as unknown as Entity;
  if (role.kind === 'empty') return { ...rest, actor: { type: 'empty', data: {} }, components };
  const item = components.find((c) => c.id === role.id)!;
  const others = components.filter((c) => c.id !== role.id);
  if (role.kind === 'primary' && role.sub !== undefined) {
    const data = { ...item.data };
    delete data['kind'];
    return { ...rest, actor: { type: item.type, sub: role.sub, data }, components: others };
  }
  return { ...rest, actor: { type: item.type, data: item.data }, components: others };
}

/**
 * What `defaultScene()` returned up to S401 (the iPhone Source and iPhone Camera in it, Main
 * Camera live on the iPhone Camera, the Orbit Camera; C402's Main Camera Orbit not): an old scene file migrates to exactly this, and S401 adds
 * the iPhone to a new scene through Add > Input > iPhone instead.
 */
/** G1d: the entities without the VFX lane entities scene version 8 adds (an older file's set). */
export function beforeVfxLanes<T extends { id: string }>(entities: readonly T[]): T[] {
  const lanes = new Set(LEGACY_VFX_LANES.map((l) => l.lane));
  return entities.filter((e) => !lanes.has(e.id));
}

export function legacyDefaultScene(): Scene {
  const s = defaultScene();
  const at = (id: string) => s.entities.findIndex((e) => e.id === id);
  const out = s.entities.slice();
  out.splice(at(DEFAULT_ENTITY_IDS.grid) + 1, 0, {
    id: DEFAULT_ENTITY_IDS.captureSource,
    name: 'Capture Source',
    parent: null,
    transform: identityTransform(),
    components: [
      { id: `c-${IPHONE_SOURCE_ACTOR}`, type: IPHONE_SOURCE_ACTOR, data: { enabled: true } },
    ],
  });
  // the C401 rig (Main Camera live on the iPhone Camera, iPhone Camera, Orbit Camera) in place of
  // C402's Main Camera with Orbit
  const m = out.findIndex((e) => e.id === DEFAULT_ENTITY_IDS.mainCamera);
  out.splice(m, 1, ...defaultCameraEntities());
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
      transform: { t: [0, 3, 0], r: quatFromZ(DEFAULT_SUN_FROM), s: [1, 1, 1] },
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
