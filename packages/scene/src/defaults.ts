/**
 * The default scene of a new sketch folder (SC02, decision 0014 Q21): the core systems as
 * entities, so each can be switched off (or removed) like any entity: the stage-1 free particles
 * (drawn in the stage-3 views, no capture needed), the ground grid, one directional light (`sun`,
 * T414 / T415: it casts the shadow), the Main Camera (C402: Live empty, an Orbit on the
 * `camera.orbit*` params on the Main Camera itself; no Orbit Camera actor), and (P401) a Post
 * Process Volume at the default Post / Grade values.
 *
 * S401 (decision 0015 Q81): NO iPhone content. The iPhone Source and iPhone Camera come with
 * Add > Input > iPhone (the iPhone extension); the capture point cloud lane is gated by the
 * capture system (an enabled iPhone Source), so it appears with them. The reserved ids of the
 * iPhone entities stay in `DEFAULT_ENTITY_IDS` so a new entity never takes them by accident.
 */
import {
  CAMERA_ACTOR,
  DEFAULT_CAMERA_BLEND,
  DEFAULT_ORBIT,
  DEFAULT_CAMERA_FAR,
  DEFAULT_CAMERA_FOV,
  DEFAULT_CAMERA_NEAR,
  IPHONE_CAMERA_ACTOR,
  IPHONE_CAMERA_BLEND_IN,
  ORBIT_CAMERA_BLEND_IN,
  ORBIT_COMPONENT,
  ORBIT_PARAM_IDS,
  VIRTUAL_CAMERA_ACTOR,
} from './cameras';
import {
  POST_PROCESS_ACTOR,
  POST_PROCESS_ENTITY_ID,
  POST_PROCESS_LABEL,
  postProcessData,
} from './post-process';
import { componentList } from './components';
import { LEGACY_VFX_LANES, legacyVfxLaneEntity } from './vfx-instances';
import { quatToEulerDeg, tidyDeg } from './rotation';
import {
  SCENE_VERSION,
  type Entity,
  type EulerDeg,
  type JsonObject,
  type Quat,
  type Scene,
  type Transform,
} from './types';

/**
 * The iPhone extension's capture-source actor type (apps/desktop `shared/extensions/iphone.ts`). Named here
 * as data only, for the default scene and the v1 migration (`captureSource` -> this type); the
 * core never imports the extension, and without it the entity is a Missing one.
 */
export const IPHONE_SOURCE_ACTOR = 'iphoneSource';

/** Ids of the default scene's entities. */
export const DEFAULT_ENTITY_IDS = {
  particles: 'particles',
  grid: 'grid',
  captureSource: 'capture-source',
  sun: 'sun',
  mainCamera: 'main-camera',
  iphoneCamera: 'iphone-camera',
  orbitCamera: 'orbit-camera',
  postProcess: POST_PROCESS_ENTITY_ID,
} as const;

/** T414: the default directional light shines FROM this world direction (unnormalised). */
export const DEFAULT_SUN_FROM: readonly [number, number, number] = [0.4, 0.8, 0.3];
/** Irradiance of the default light: about PI, so a white surface facing it shows about 1. */
export const DEFAULT_SUN_INTENSITY = 3;

/** The quaternion taking local +Z to unit `to` (run time; v1..v6 fixtures stored this). */
export function quatFromZ(to: readonly [number, number, number]): Quat {
  const l = Math.hypot(to[0], to[1], to[2]);
  const t = [to[0] / l, to[1] / l, to[2] / l] as const;
  if (t[2] < -0.999999) return [0, 1, 0, 0];
  // axis = z x t, w = 1 + z . t, normalised (half-angle quaternion)
  const q: Quat = [-t[1], t[0], 0, 1 + t[2]];
  const n = Math.hypot(q[0], q[1], q[2], q[3]);
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}

/**
 * The stored rotation (Euler degrees, YXZ, principal and tidy-rounded) taking local +Z to `to`
 * (a directional light travels along its local -Z). V605: degrees, not a quaternion.
 */
export function rotationFromZ(to: readonly [number, number, number]): EulerDeg {
  return quatToEulerDeg(quatFromZ(to));
}

/** The lane id of the stage-1 free particles (packages/vfx `free-particles`). */
export const FREE_PARTICLES_LANE = 'free-particles';

export function identityTransform(): Transform {
  return { t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] };
}

/** The Camera actor's default data (live = none). */
export function defaultCameraData(live: string | null = null) {
  return {
    live,
    blend: DEFAULT_CAMERA_BLEND,
    fov: DEFAULT_CAMERA_FOV,
    near: DEFAULT_CAMERA_NEAR,
    far: DEFAULT_CAMERA_FAR,
  };
}

/** A Virtual Camera's default data (`blendIn: null` = the Camera's blend). */
export function defaultVirtualCameraData(blendIn: number | null = null) {
  return {
    enabled: true,
    fov: DEFAULT_CAMERA_FOV,
    near: DEFAULT_CAMERA_NEAR,
    far: DEFAULT_CAMERA_FAR,
    blendIn,
  };
}

/** The iPhone Camera's default data (lens and pose come from the capture). */
export function defaultIphoneCameraData() {
  return { enabled: true, blendIn: IPHONE_CAMERA_BLEND_IN };
}

/**
 * The default Orbit (the Main Camera's in a new scene, the Orbit Camera preset's): on the
 * `camera.orbit*` params, target null (around the actor's authored position, C402), no lag.
 */
export function defaultOrbitCameraOrbit() {
  return {
    target: null,
    distance: { param: ORBIT_PARAM_IDS.distance },
    yaw: { param: ORBIT_PARAM_IDS.yaw },
    pitch: { param: ORBIT_PARAM_IDS.pitch },
    lag: 0,
  };
}

/**
 * C401: the default cameras: Main Camera (live = the iPhone Camera), iPhone Camera, Orbit Camera,
 * at the root with identity transforms (`ids` lets a migration pick free ids).
 */
export function defaultCameraEntities(
  ids: { main: string; iphone: string; orbit: string } = {
    main: DEFAULT_ENTITY_IDS.mainCamera,
    iphone: DEFAULT_ENTITY_IDS.iphoneCamera,
    orbit: DEFAULT_ENTITY_IDS.orbitCamera,
  },
): Entity[] {
  const root = (id: string, name: string, components: Entity['components']): Entity => ({
    id,
    name,
    parent: null,
    transform: identityTransform(),
    components,
  });
  return [
    root(ids.main, 'Main Camera', componentList([CAMERA_ACTOR, defaultCameraData(ids.iphone)])),
    root(
      ids.iphone,
      'iPhone Camera',
      componentList([IPHONE_CAMERA_ACTOR, defaultIphoneCameraData()]),
    ),
    root(
      ids.orbit,
      'Orbit Camera',
      componentList(
        [VIRTUAL_CAMERA_ACTOR, defaultVirtualCameraData(ORBIT_CAMERA_BLEND_IN)],
        [ORBIT_COMPONENT, defaultOrbitCameraOrbit()],
      ),
    ),
  ];
}

/**
 * P401: the default Post Process Volume (`values` by param id: the migration passes the last-good
 * params; none = the defaults).
 */
export function defaultPostProcessEntity(
  id: string = POST_PROCESS_ENTITY_ID,
  values?: Readonly<Record<string, unknown>>,
): Entity {
  return {
    id,
    name: POST_PROCESS_LABEL,
    parent: null,
    transform: identityTransform(),
    components: componentList([POST_PROCESS_ACTOR, postProcessData(values)]),
  };
}

/**
 * C402 (decision 0015 Q87): the default camera of a NEW scene: the Main Camera alone, Live empty
 * (its own view), with an Orbit on the `camera.orbit*` params around its authored position (the
 * origin), so the first picture is the S401 Orbit Camera's. No Orbit Camera actor: shots (Virtual
 * Camera / iPhone Camera) are added when wanted. (`defaultCameraEntities` is the older migration
 * rig that also holds the iPhone Camera and the Orbit Camera.)
 */
/**
 * P404: the default Main Camera's authored pose = where its Orbit starts (yaw / pitch / distance
 * at `DEFAULT_ORBIT` around the origin, looking at it): in Edit the behaviours are paused and the
 * Game view shows the authored pose, so Edit and the first frame of Play show the same picture.
 * (Camera looks along -Z, Y up: rotation = yaw about Y, then -pitch about X.)
 */
export function defaultOrbitStartTransform(): Transform {
  const y = (DEFAULT_ORBIT.yaw * Math.PI) / 180;
  const p = (DEFAULT_ORBIT.pitch * Math.PI) / 180;
  const d = DEFAULT_ORBIT.distance;
  const eye: [number, number, number] = [
    d * Math.cos(p) * Math.sin(y),
    d * Math.sin(p),
    d * Math.cos(p) * Math.cos(y),
  ];
  // V605: YXZ degrees: pitch x = -orbit pitch (Orbit's positive pitch looks down), yaw y
  return {
    t: eye,
    r: [tidyDeg(-DEFAULT_ORBIT.pitch), tidyDeg(DEFAULT_ORBIT.yaw), 0],
    s: [1, 1, 1],
  };
}

export function defaultSceneCameras(): Entity[] {
  const [main] = defaultCameraEntities();
  return [
    {
      ...main!,
      transform: defaultOrbitStartTransform(),
      components: componentList(
        [CAMERA_ACTOR, defaultCameraData(null)],
        [ORBIT_COMPONENT, defaultOrbitCameraOrbit()],
      ),
    },
  ];
}

export function defaultScene(): Scene {
  const entity = (id: string, name: string, type: string, data: JsonObject): Entity => ({
    id,
    name,
    parent: null,
    transform: identityTransform(),
    components: componentList([type, data]),
  });
  return {
    version: SCENE_VERSION,
    entities: [
      entity(DEFAULT_ENTITY_IDS.particles, 'Particles', 'particles', {
        lane: FREE_PARTICLES_LANE,
        enabled: true,
      }),
      entity(DEFAULT_ENTITY_IDS.grid, 'Grid', 'grid', { enabled: true }),
      // T414: one directional light so the deferred-lit meshes look lit
      {
        ...entity(DEFAULT_ENTITY_IDS.sun, 'Directional Light', 'light', {
          kind: 'directional',
          color: [1, 1, 1],
          intensity: DEFAULT_SUN_INTENSITY,
          castShadows: true, // T415: the directional shadow map
        }),
        transform: { t: [0, 3, 0], r: rotationFromZ(DEFAULT_SUN_FROM), s: [1, 1, 1] },
      },
      ...defaultSceneCameras(),
      // P401: the Post / Grade settings at their defaults (the look the app had)
      defaultPostProcessEntity(),
      // G1d: the VFX lanes the app ran from its lane config, as entities (Throttle 0 = asleep)
      ...LEGACY_VFX_LANES.map(({ lane, name }) => legacyVfxLaneEntity(lane, lane, name)),
    ],
  };
}
