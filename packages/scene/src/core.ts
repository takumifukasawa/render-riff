/**
 * A401: the core's actor types, components and Add-menu presets (decision 0015 "Actor types"),
 * registered into the app-wide `sceneRegistry`. Each type's data is checked here (R411: every
 * field a renderer reads; extra keys stay allowed as plain JSON). C401: Camera / Virtual Camera
 * and the Orbit / Follow components (cameras.ts); A402: Light Spot is added to the Light type through
 * `registerComponentKind`. V604 (decision 0024 A): the v5 actor types are component types marked
 * `primary` (the Empty is no type: an entity without a primary component).
 */
import { finiteTuple, isAnimatableNumber, isId, optionalBool } from './checks';
import {
  CAMERA_ACTOR,
  DEFAULT_ORBIT,
  FOLLOW_COMPONENT,
  ORBIT_CAMERA_BLEND_IN,
  ORBIT_COMPONENT,
  VIRTUAL_CAMERA_ACTOR,
} from './cameras';
import {
  defaultCameraData,
  defaultOrbitCameraOrbit,
  defaultVirtualCameraData,
  DEFAULT_ENTITY_IDS,
  DEFAULT_SUN_FROM,
  DEFAULT_SUN_INTENSITY,
  FREE_PARTICLES_LANE,
  rotationFromZ,
} from './defaults';
import { componentList } from './components';
import { registerPostProcessType } from './post-process';
import {
  createSceneRegistry,
  registerComponentKind,
  registerAddPreset,
  registerComponentType,
  sceneRegistry,
  type SceneRegistry,
} from './registry';
import {
  defaultTimelineDirectorData,
  TIMELINE_DIRECTOR_COMPONENT,
  TIMELINE_DIRECTOR_PROPS,
  timelineDirectorProblem,
} from './timeline-director';
import { materialRefProblem } from './material-ref';
import { meshParamsProblem } from './mesh-material';
import { DEFAULT_SDF_MAP_FILE, isSdfMapFile, type JsonObject } from './types';
import { vfxOverridesProblem } from './vfx-instances';

/** T416: a new SDF object's proxy half extents. */
export const DEFAULT_SDF_SIZE: [number, number, number] = [0.5, 0.5, 0.5];
/** R412: a new point light's irradiance scale (inverse square: about 1.25 at 2 m) and height. */
export const DEFAULT_POINT_LIGHT_INTENSITY = 5;
/** G402: a new point light's range (m; smooth window to 0 at the range, 0 = inverse square only). */
export const DEFAULT_POINT_LIGHT_RANGE = 10;
/** A402: a new spot light: irradiance scale, range (m), inner / outer half angle (radians), position. */
export const DEFAULT_SPOT_LIGHT_INTENSITY = 10;
export const DEFAULT_SPOT_LIGHT_RANGE = 10;
export const DEFAULT_SPOT_LIGHT_INNER_ANGLE = 0.35;
export const DEFAULT_SPOT_LIGHT_OUTER_ANGLE = 0.6;
export const DEFAULT_SPOT_LIGHT_POSITION: [number, number, number] = [0, 3, 0];
export const DEFAULT_POINT_LIGHT_POSITION: [number, number, number] = [0, 2, 0];

const color3 = (d: JsonObject): string | null =>
  finiteTuple(d['color'], 3) ? null : 'color must be 3 finite numbers';
const enabledProblem = (d: JsonObject): string | null =>
  optionalBool(d, 'enabled') ? null : 'enabled must be a boolean';

const positive = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v) && v > 0;

/** G402 point: `range` is optional (absent = 0 = no limit, so older files keep their look); present = finite >= 0. */
function pointProblem(d: JsonObject): string | null {
  const range = d['range'];
  if (range === undefined) return null;
  if (typeof range !== 'number' || !Number.isFinite(range) || range < 0)
    return 'range must be a number >= 0';
  return null;
}

/** A402 spot: `range` >= 0 (0 = inverse square only), 0 <= innerAngle <= outerAngle < PI/2 (radians). */
function spotProblem(d: JsonObject): string | null {
  const range = d['range'];
  if (typeof range !== 'number' || !Number.isFinite(range) || range < 0)
    return 'range must be a number >= 0';
  const inner = d['innerAngle'];
  const outer = d['outerAngle'];
  if (typeof inner !== 'number' || !Number.isFinite(inner) || inner < 0)
    return 'innerAngle must be radians >= 0';
  if (typeof outer !== 'number' || !Number.isFinite(outer) || outer >= Math.PI / 2)
    return 'outerAngle must be radians below PI/2';
  if (inner > outer) return 'innerAngle must not exceed outerAngle';
  return null;
}

/** C401 lens: `fov` vertical degrees in (0, 180), `near` > 0, `far` > near. */
function lensProblem(d: JsonObject): string | null {
  const fov = d['fov'];
  if (!positive(fov) || (fov as number) >= 180) return 'fov must be degrees in (0, 180)';
  if (!positive(d['near'])) return 'near must be a positive number';
  const far = d['far'];
  if (!positive(far) || (far as number) <= (d['near'] as number))
    return 'far must be a number above near';
  return null;
}

/** Seconds >= 0 at `key` (or null when `nullable`). */
function secondsProblem(d: JsonObject, key: string, nullable: boolean): string | null {
  const v = d[key];
  if (nullable && v === null) return null;
  return typeof v === 'number' && Number.isFinite(v) && v >= 0
    ? null
    : `${key} must be seconds >= 0${nullable ? ' or null' : ''}`;
}

const targetProblem = (c: JsonObject): string | null =>
  c['target'] === null || isId(c['target']) ? null : 'target must be an entity id or null';

const RESOLUTIONS: ReadonlySet<unknown> = new Set(['720p', '1080p', '4K', 'native']);

/** What a mesh and an SDF object store about their look: each key is optional. */
const materialUserProblem = (d: JsonObject): string | null =>
  (d['color'] === undefined ? null : color3(d)) ?? materialRefProblem(d) ?? meshParamsProblem(d);

/** Registers the core types and presets into `r`. */
export function registerCoreTypes(r: SceneRegistry): void {
  registerComponentType(r, {
    primary: true,
    addable: true,
    id: 'mesh',
    label: 'Mesh',
    icon: 'mesh',
    owner: 'core',
    // M1a: every kind is a shape of gpu-pass `mesh-shapes.ts`, inside the unit cube
    kinds: [
      { id: 'cube', label: 'Cube', icon: 'cube' },
      { id: 'sphere', label: 'Sphere', icon: 'sphere' },
      { id: 'plane', label: 'Plane', icon: 'plane' },
    ],
    // M1b: no stored colour or params = the material's values (mesh-material.ts)
    defaultData: () => ({}),
    validate: materialUserProblem,
  });
  registerComponentType(r, {
    primary: true,
    addable: true,
    id: 'sdf',
    label: 'SDF Object',
    feature: 'sdf',
    icon: 'sdf',
    owner: 'core',
    // M4S: as a mesh, no stored colour or params = the material's values, or without a material
    // the built-in ones in `DEFAULT_SDF_COLOR`
    defaultData: () => ({
      map: DEFAULT_SDF_MAP_FILE,
      size: [...DEFAULT_SDF_SIZE],
    }),
    validate: (d) => {
      if (!isSdfMapFile(d['map'])) return 'map must be a <name>.glsl file name';
      const size = d['size'];
      if (!finiteTuple(size, 3) || !(size as number[]).every((x) => x > 0))
        return 'size must be 3 positive numbers';
      return materialUserProblem(d) ?? enabledProblem(d);
    },
  });
  registerComponentType(r, {
    primary: true,
    addable: true,
    id: 'light',
    label: 'Light',
    icon: 'light',
    owner: 'core',
    kinds: [
      {
        id: 'directional',
        label: 'Directional',
        icon: 'light-directional',
        defaultData: () => ({
          color: [1, 1, 1],
          intensity: DEFAULT_SUN_INTENSITY,
          castShadows: true, // T415: the directional shadow map
        }),
      },
      {
        id: 'point',
        label: 'Point',
        icon: 'light-point',
        defaultData: () => ({
          color: [1, 1, 1],
          intensity: DEFAULT_POINT_LIGHT_INTENSITY,
          range: DEFAULT_POINT_LIGHT_RANGE,
        }),
      },
    ],
    defaultData: () => ({ color: [1, 1, 1], intensity: 1 }),
    // R411: colour / intensity are read by the output's light packing every frame
    validate: (d, kind) => {
      const c = color3(d);
      if (c) return c;
      if (!isAnimatableNumber(d['intensity']))
        return 'intensity must be a finite number or {param: "<ns>.<id>"}';
      if (!optionalBool(d, 'castShadows')) return 'castShadows must be a boolean';
      if (kind === 'point') return pointProblem(d);
      return kind === 'spot' ? spotProblem(d) : null;
    },
  });
  // A402: Spot joins the Light type through the registry's extension point (`castShadows` is
  // stored but ignored: spot shadows are not implemented yet).
  registerComponentKind(r, 'light', {
    id: 'spot',
    label: 'Spot',
    icon: 'light-spot',
    defaultData: () => ({
      color: [1, 1, 1],
      intensity: DEFAULT_SPOT_LIGHT_INTENSITY,
      range: DEFAULT_SPOT_LIGHT_RANGE,
      innerAngle: DEFAULT_SPOT_LIGHT_INNER_ANGLE,
      outerAngle: DEFAULT_SPOT_LIGHT_OUTER_ANGLE,
      castShadows: false,
    }),
  });
  registerComponentType(r, {
    primary: true,
    addable: true,
    id: 'grid',
    label: 'Grid',
    icon: 'grid',
    owner: 'core',
    defaultData: () => ({ enabled: true }),
    validate: (d) => (typeof d['enabled'] === 'boolean' ? null : 'enabled must be a boolean'),
  });
  registerComponentType(r, {
    primary: true,
    addable: true,
    id: 'particles',
    label: 'Particles',
    feature: 'vfx.lane',
    icon: 'particles',
    owner: 'core',
    defaultData: () => ({ lane: FREE_PARTICLES_LANE, enabled: true }),
    validate: (d) =>
      isId(d['lane'])
        ? (enabledProblem(d) ?? vfxOverridesProblem(d))
        : 'lane must be a non-empty string',
  });

  // C401 cameras (cameras.ts). The legacy v1 `camera` component migrates into these (v2 -> v3).
  registerComponentType(r, {
    primary: true,
    addable: true,
    id: CAMERA_ACTOR,
    label: 'Camera',
    icon: 'camera',
    owner: 'core',
    defaultData: () => defaultCameraData(),
    validate: (d) => {
      const live = d['live'];
      if (live !== null && !isId(live)) return 'live must be an entity id or null';
      return secondsProblem(d, 'blend', false) ?? lensProblem(d);
    },
  });
  registerComponentType(r, {
    primary: true,
    addable: true,
    id: VIRTUAL_CAMERA_ACTOR,
    label: 'Virtual Camera',
    icon: 'virtual-camera',
    owner: 'core',
    camera: 'virtual',
    defaultData: () => defaultVirtualCameraData(),
    validate: (d) => enabledProblem(d) ?? secondsProblem(d, 'blendIn', true) ?? lensProblem(d),
  });
  registerComponentType(r, {
    id: ORBIT_COMPONENT,
    label: 'Orbit',
    icon: 'orbit',
    owner: 'core',
    addable: true,
    defaultData: () => ({
      target: null,
      distance: DEFAULT_ORBIT.distance,
      yaw: DEFAULT_ORBIT.yaw,
      pitch: DEFAULT_ORBIT.pitch,
      lag: 0,
    }),
    validate: (c) => {
      const t = targetProblem(c);
      if (t) return t;
      for (const k of ['distance', 'yaw', 'pitch'])
        if (!isAnimatableNumber(c[k]))
          return `${k} must be a finite number or {param: "<ns>.<id>"}`;
      return secondsProblem(c, 'lag', false) ?? enabledProblem(c);
    },
  });
  registerComponentType(r, {
    id: FOLLOW_COMPONENT,
    label: 'Follow',
    icon: 'follow',
    owner: 'core',
    addable: true,
    defaultData: () => ({ target: null, positionLag: 0, rotationLag: 0 }),
    validate: (c) =>
      targetProblem(c) ??
      secondsProblem(c, 'positionLag', false) ??
      secondsProblem(c, 'rotationLag', false) ??
      enabledProblem(c),
  });
  // TL05 (decision 0028 §8): plays a timeline asset; the inspector draws its props (no section)
  registerComponentType(r, {
    id: TIMELINE_DIRECTOR_COMPONENT,
    label: 'Timeline Director',
    owner: 'core',
    addable: true,
    defaultData: () => defaultTimelineDirectorData(),
    props: TIMELINE_DIRECTOR_PROPS,
    validate: (d) => timelineDirectorProblem(d),
  });

  // Legacy v1 component (R411): kept on migrated entities, never read, not offered in Add
  // Component (C401 decision: the render resolution is the app's setting, the camera the Camera
  // actor).
  registerComponentType(r, {
    id: 'output',
    label: 'Output (legacy)',
    owner: 'core',
    addable: false,
    defaultData: () => ({ camera: null, resolution: '1080p', scale: 1 }),
    validate: (out) => {
      if (out['camera'] !== null && !isId(out['camera']))
        return 'camera must be an entity id or null';
      if (!RESOLUTIONS.has(out['resolution']))
        return 'resolution must be one of 720p, 1080p, 4K, native';
      const scale = out['scale'];
      if (typeof scale !== 'number' || !(scale > 0 && scale <= 1)) return 'scale must be in (0, 1]';
      return null;
    },
  });

  const core = { owner: 'core' } as const;
  registerAddPreset(r, { ...core, id: 'empty', label: 'Empty', group: 'Basic' });
  registerAddPreset(r, {
    ...core,
    id: 'cube',
    label: 'Cube',
    group: 'Mesh',
    component: 'mesh',
    kind: 'cube',
  });
  registerAddPreset(r, {
    ...core,
    id: 'sphere',
    label: 'Sphere',
    group: 'Mesh',
    component: 'mesh',
    kind: 'sphere',
  });
  registerAddPreset(r, {
    ...core,
    id: 'plane',
    label: 'Plane',
    group: 'Mesh',
    component: 'mesh',
    kind: 'plane',
  });
  registerAddPreset(r, {
    ...core,
    id: 'sdf',
    label: 'SDF Object',
    group: 'Mesh',
    component: 'sdf',
  });
  registerAddPreset(r, {
    ...core,
    id: 'directional-light',
    label: 'Directional Light',
    group: 'Light',
    component: 'light',
    kind: 'directional',
    defaultId: DEFAULT_ENTITY_IDS.sun,
    make: () => ({ transform: { t: [0, 3, 0], r: rotationFromZ(DEFAULT_SUN_FROM), s: [1, 1, 1] } }),
  });
  registerAddPreset(r, {
    ...core,
    id: 'point-light',
    label: 'Point Light',
    group: 'Light',
    component: 'light',
    kind: 'point',
    make: () => ({
      transform: { t: [...DEFAULT_POINT_LIGHT_POSITION], r: [0, 0, 0], s: [1, 1, 1] },
    }),
  });
  registerAddPreset(r, {
    ...core,
    id: 'spot-light',
    label: 'Spot Light',
    group: 'Light',
    component: 'light',
    kind: 'spot',
    // aimed straight down (the light shines along its local -Z)
    make: () => ({
      transform: { t: [...DEFAULT_SPOT_LIGHT_POSITION], r: rotationFromZ([0, 1, 0]), s: [1, 1, 1] },
    }),
  });
  registerAddPreset(r, {
    ...core,
    id: 'grid',
    label: 'Grid',
    group: 'Effects',
    component: 'grid',
    defaultId: DEFAULT_ENTITY_IDS.grid,
  });
  registerAddPreset(r, {
    ...core,
    id: 'camera',
    label: 'Camera',
    group: 'Camera',
    component: CAMERA_ACTOR,
    defaultId: DEFAULT_ENTITY_IDS.mainCamera,
  });
  registerAddPreset(r, {
    ...core,
    id: 'virtual-camera',
    label: 'Virtual Camera',
    group: 'Camera',
    component: VIRTUAL_CAMERA_ACTOR,
  });
  registerAddPreset(r, {
    ...core,
    id: 'orbit-camera',
    label: 'Orbit Camera',
    group: 'Camera',
    component: VIRTUAL_CAMERA_ACTOR,
    defaultId: DEFAULT_ENTITY_IDS.orbitCamera,
    make: () => ({
      data: defaultVirtualCameraData(ORBIT_CAMERA_BLEND_IN),
      components: componentList([ORBIT_COMPONENT, defaultOrbitCameraOrbit()]),
    }),
  });
  registerAddPreset(r, {
    ...core,
    id: 'particles',
    label: 'Particles',
    group: 'Effects',
    component: 'particles',
    defaultId: DEFAULT_ENTITY_IDS.particles,
  });
  // P401: the Post Process Volume (post-process.ts; Add menu Effects)
  registerPostProcessType(r);
}

/** A registry with the core types only (tests; the app uses `sceneRegistry`). */
export function createCoreRegistry(): SceneRegistry {
  const r = createSceneRegistry();
  registerCoreTypes(r);
  return r;
}

// The app-wide registry (registry.ts) gets the core types when this module loads.
registerCoreTypes(sceneRegistry);
export { sceneRegistry };
