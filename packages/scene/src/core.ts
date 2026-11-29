/**
 * A401: the core's actor types, components and Add-menu presets (decision 0015 "Actor types"),
 * registered into the app-wide `sceneRegistry`. Each type's data is checked here (R411: every
 * field a renderer reads; extra keys stay allowed as plain JSON). Camera / Virtual Camera and the
 * Orbit / Follow components come with task C401, Light Spot with A402 (`registerActorSubType`).
 */
import { finiteTuple, isAnimatableNumber, isId, optionalBool } from './checks';
import {
  DEFAULT_ENTITY_IDS,
  DEFAULT_SUN_FROM,
  DEFAULT_SUN_INTENSITY,
  FREE_PARTICLES_LANE,
  rotationFromZ,
} from './defaults';
import {
  createSceneRegistry,
  registerActorType,
  registerAddPreset,
  registerComponentType,
  type SceneRegistry,
} from './registry';
import { DEFAULT_SDF_MAP_FILE, isSdfMapFile, type JsonObject } from './types';

/** Default colour of a new cube (sRGB-authored, light grey). */
export const DEFAULT_CUBE_COLOR: [number, number, number] = [0.8, 0.8, 0.8];
/** T416: a new SDF object's colour (sRGB-authored) and proxy half extents. */
export const DEFAULT_SDF_COLOR: [number, number, number] = [0.85, 0.55, 0.3];
export const DEFAULT_SDF_SIZE: [number, number, number] = [0.5, 0.5, 0.5];
/** R412: a new point light's irradiance scale (inverse square: about 1.25 at 2 m) and height. */
export const DEFAULT_POINT_LIGHT_INTENSITY = 5;
export const DEFAULT_POINT_LIGHT_POSITION: [number, number, number] = [0, 2, 0];

const color3 = (d: JsonObject): string | null =>
  finiteTuple(d['color'], 3) ? null : 'color must be 3 finite numbers';
const enabledProblem = (d: JsonObject): string | null =>
  optionalBool(d, 'enabled') ? null : 'enabled must be a boolean';

const RESOLUTIONS: ReadonlySet<unknown> = new Set(['720p', '1080p', '4K', 'native']);

/** Registers the core types and presets into `r`. */
export function registerCoreTypes(r: SceneRegistry): void {
  registerActorType(r, {
    id: 'empty',
    label: 'Empty',
    icon: 'empty',
    owner: 'core',
    defaultData: () => ({}),
  });
  registerActorType(r, {
    id: 'mesh',
    label: 'Mesh',
    icon: 'mesh',
    owner: 'core',
    subTypes: [{ id: 'cube', label: 'Cube', icon: 'cube' }],
    defaultData: () => ({ color: [...DEFAULT_CUBE_COLOR] }),
    validate: color3,
  });
  registerActorType(r, {
    id: 'sdf',
    label: 'SDF Object',
    icon: 'sdf',
    owner: 'core',
    defaultData: () => ({
      map: DEFAULT_SDF_MAP_FILE,
      size: [...DEFAULT_SDF_SIZE],
      color: [...DEFAULT_SDF_COLOR],
    }),
    validate: (d) => {
      if (!isSdfMapFile(d['map'])) return 'map must be a <name>.glsl file name';
      const size = d['size'];
      if (!finiteTuple(size, 3) || !(size as number[]).every((x) => x > 0))
        return 'size must be 3 positive numbers';
      return color3(d) ?? enabledProblem(d);
    },
  });
  registerActorType(r, {
    id: 'light',
    label: 'Light',
    icon: 'light',
    owner: 'core',
    subTypes: [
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
        defaultData: () => ({ color: [1, 1, 1], intensity: DEFAULT_POINT_LIGHT_INTENSITY }),
      },
    ],
    defaultData: () => ({ color: [1, 1, 1], intensity: 1 }),
    // R411: colour / intensity are read by the output's light packing every frame
    validate: (d) => {
      const c = color3(d);
      if (c) return c;
      if (!isAnimatableNumber(d['intensity']))
        return 'intensity must be a finite number or {param: "<ns>.<id>"}';
      return optionalBool(d, 'castShadows') ? null : 'castShadows must be a boolean';
    },
  });
  registerActorType(r, {
    id: 'grid',
    label: 'Grid',
    icon: 'grid',
    owner: 'core',
    defaultData: () => ({ enabled: true }),
    validate: (d) => (typeof d['enabled'] === 'boolean' ? null : 'enabled must be a boolean'),
  });
  registerActorType(r, {
    id: 'particles',
    label: 'Particles',
    icon: 'particles',
    owner: 'core',
    defaultData: () => ({ lane: FREE_PARTICLES_LANE, enabled: true }),
    validate: (d) => (isId(d['lane']) ? enabledProblem(d) : 'lane must be a non-empty string'),
  });

  // Legacy v1 components (R411): kept on migrated entities, not offered in Add Component; the
  // camera actors replace them in C401.
  registerComponentType(r, {
    id: 'camera',
    label: 'Camera (legacy)',
    owner: 'core',
    addable: false,
    defaultData: () => ({ fov: 1, near: 0.1, far: 100, role: 'game' }),
    validate: (cam) => {
      if (!isAnimatableNumber(cam['fov']))
        return 'fov must be a finite number or {param: "<ns>.<id>"}';
      const near = cam['near'];
      const far = cam['far'];
      if (typeof near !== 'number' || !Number.isFinite(near) || near <= 0)
        return 'near must be a positive number';
      if (typeof far !== 'number' || !Number.isFinite(far) || far <= near)
        return 'far must be a number above camera.near';
      if (cam['role'] !== 'game' && cam['role'] !== 'scene')
        return "role must be 'game' or 'scene'";
      return null;
    },
  });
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
  registerAddPreset(r, { ...core, id: 'empty', label: 'Empty', group: 'Basic', actor: 'empty' });
  registerAddPreset(r, {
    ...core,
    id: 'cube',
    label: 'Cube',
    group: 'Mesh',
    actor: 'mesh',
    sub: 'cube',
  });
  registerAddPreset(r, { ...core, id: 'sdf', label: 'SDF Object', group: 'Mesh', actor: 'sdf' });
  registerAddPreset(r, {
    ...core,
    id: 'directional-light',
    label: 'Directional Light',
    group: 'Light',
    actor: 'light',
    sub: 'directional',
    defaultId: DEFAULT_ENTITY_IDS.sun,
    make: () => ({ transform: { t: [0, 3, 0], r: rotationFromZ(DEFAULT_SUN_FROM), s: [1, 1, 1] } }),
  });
  registerAddPreset(r, {
    ...core,
    id: 'point-light',
    label: 'Point Light',
    group: 'Light',
    actor: 'light',
    sub: 'point',
    make: () => ({
      transform: { t: [...DEFAULT_POINT_LIGHT_POSITION], r: [0, 0, 0, 1], s: [1, 1, 1] },
    }),
  });
  registerAddPreset(r, {
    ...core,
    id: 'grid',
    label: 'Grid',
    group: 'Effects',
    actor: 'grid',
    defaultId: DEFAULT_ENTITY_IDS.grid,
  });
  registerAddPreset(r, {
    ...core,
    id: 'particles',
    label: 'Particles',
    group: 'Effects',
    actor: 'particles',
    defaultId: DEFAULT_ENTITY_IDS.particles,
  });
}

/** A registry with the core types only (tests; the app uses `sceneRegistry`). */
export function createCoreRegistry(): SceneRegistry {
  const r = createSceneRegistry();
  registerCoreTypes(r);
  return r;
}

/**
 * The app-wide registry: the core types, plus what the app's extensions register at start
 * (apps/desktop `extensions/`). Every function that takes a registry defaults to it.
 */
export const sceneRegistry: SceneRegistry = createCoreRegistry();
