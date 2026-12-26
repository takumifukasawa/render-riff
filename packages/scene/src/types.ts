/**
 * Scene state (decision 0011 #21, 0015 "Actor types"): a flat, plain-JSON entity list. No
 * functions, no GPU objects. Scripts (component definitions, modules: `script.ts`, `modules.ts`) are never serialized. Values
 * that animate / are tweakable are referenced by `<namespace>.<id>` param ids (packages/params
 * `ParamRegistry`) as plain strings.
 *
 * Now (scene version 7, decision 0024): an entity is a transform + a list of components
 * `{id, type, data}`; its role (Mesh, Light, Camera, ...) is its PRIMARY component, a kind is
 * that component's `data.kind`, and `transform.r` is Euler degrees (YXZ). The component types
 * this build knows are in the registry (`registry.ts`; core types in `core.ts`, extensions
 * register more); a component type the registry does not know is a Missing one: kept as-is,
 * never rendered, its data never edited (0015 "Unknown types", 0024 A "Missing types").
 *
 * History (older files migrate on load, `migrate.ts`):
 * A401 (scene version 2): every entity was an ACTOR of one type (and, for some types, a sub-type,
 * as in PaleGL: Light = Directional / Point) with that type's data, plus extra components.
 * Version-1 scenes migrate on load.
 *
 * C401 (scene version 3, decision 0015 "Cameras"): the camera types (`camera`, `virtualCamera`;
 * the iPhone extension's `iphoneCamera`) and the Orbit / Follow components. Version-2 scenes
 * migrate on load: the legacy `camera` component becomes a Camera, and a scene without
 * cameras gets the default Main Camera + iPhone Camera + Orbit Camera.
 */
/*
 * P401 (scene version 4, decision 0015 addendum Q68): the Post Process Volume
 * (`postProcess`, post-process.ts) holds the Post / Grade settings. Version-3 scenes migrate on
 * load: a volume holding the values the app had (the last-good params) is appended.
 */
/*
 * SA01 (scene version 5, decision 0022 A): `components` is a flat list of items `{id, type, data}`
 * with stable ids (unique within the entity); several components of one type are allowed. Op paths
 * address an item by its id (`['components', '<id>', 'data', ...]`, ops.ts). Version-4 scenes
 * migrate on load: each map entry becomes an item with the id `c-<type>` (`migrate.ts`).
 */
/*
 * V604 (scene version 6, decision 0024 A): an entity is a transform + components. The v5 actor
 * became the entity's PRIMARY component (a component of a type registered `primary`, `role.ts`);
 * its sub-type is the component's `data.kind`; an Empty has no primary. Version-5 scenes migrate
 * on load: the actor becomes the first component (`migrate.ts`).
 */
/*
 * V605 (scene version 7, decision 0024 B): `transform.r` is Euler degrees `[x, y, z]`, order YXZ
 * (`rotation.ts`), kept as given (no wrap). Version-6 scenes migrate on load: the quaternion
 * becomes the principal triple (`migrate.ts`).
 */
/*
 * G1d (scene version 8, decision 0043 #6): VFX lanes are `particles` entities (`vfx-instances.ts`);
 * version-7 scenes get the four lanes the app used to run as entities on load.
 */
export const SCENE_VERSION = 8 as const;

export type Vec3 = [number, number, number];
/** Quaternion x, y, z, w (run time only: world matrices, rigs, blending; never stored). */
export type Quat = [number, number, number, number];
/**
 * Euler degrees `[x, y, z]`, order YXZ (R = Ry * Rx * Rz; +x looks up, +y turns left, +z rolls
 * counter-clockwise seen from behind). Kept as given: 720 stays 720.
 */
export type EulerDeg = [number, number, number];

/** `<namespace>.<id>`: a global param id. */
export type ParamRef = string;
/** A literal or a reference to a param. */
export type Animatable<T> = T | { param: ParamRef };

/** A plain JSON object (a component's data). */
export type JsonObject = { [key: string]: unknown };

export interface Transform {
  t: Vec3;
  /** Euler degrees (YXZ), |v| <= 1e6. */
  r: EulerDeg;
  s: Vec3;
}

// --- core primary component data (per primary type; core.ts validates each) ------------------
// V604: every component's data may carry `enabled` (absent = on; decision 0024 Open 3), and a type
// with kinds carries its `kind`.

/** `mesh` (kind `cube` / `sphere` / `plane`, inside the unit cube). Off = not drawn. */
export interface MeshData {
  kind?: string;
  enabled?: boolean;
  /**
   * sRGB-authored 0..1 (like a colour picker); renderers linearise it. Absent = the material's
   * colour (built-in: light grey).
   */
  color?: [number, number, number];
  /**
   * The material it is drawn with: the id of a project file `materials/<id>.material.json`. Absent
   * = `materials/default.material.json` when the project has one, else the built-in material.
   */
  material?: string;
  /**
   * This entity's values of the material's params (absent = the material's). Built-in: `roughness`
   * and `metallic` 0..1, `emissive` = linear HDR `[r, g, b]` (may be above 1),
   * `emissiveIntensity` 0..10 = times `emissive`. A value that does not fit is ignored with a
   * warning in the Console.
   */
  params?: MeshParamOverrides;
}
/** `MeshData.params`: `{"<param>": value}`. */
export type MeshParamOverrides = {
  [param: string]: number | boolean | number[];
};
/** `light` (kind `directional` / `point` / `spot`). Shines along its local -Z. Off = no light. */
export interface LightData {
  kind?: LightKind;
  enabled?: boolean;
  color: [number, number, number];
  intensity: Animatable<number>;
  /**
   * T415: a directional light may cast the shadow map's shadow (the first directional light with
   * it on does; one map, CSM later). Absent = true. Point and spot lights ignore it (no shadows
   * yet).
   */
  castShadows?: boolean;
  /** A402 spot: falloff window radius in metres (0 = inverse square only). */
  range?: number;
  /** A402 spot: inner (full intensity) / outer (zero) half angle, radians, inner <= outer < PI/2. */
  innerAngle?: number;
  outerAngle?: number;
}
/**
 * `sdf` (T416): an object-space raymarched SDF object (decision 0014 Q20: entities reference
 * shader files). `map` names its `float map(vec3 p)` GLSL file in the sketch folder `sdf/`
 * (`sketches/sdf/<map>`, e.g. `sphere.glsl`; one compiled pipeline per file, shared by every
 * entity that references it). `size` = the proxy box's half extents in object units (the march
 * runs only inside it; the transform scales / places it).
 * M4S: `material`, `params` and `color` are as a mesh's, with one difference: without `material` it
 * has none (never `default`). It is then drawn with its colour and the map file's `surface()`. A
 * material with a GLSL file replaces that `surface()`; one with values only gives its start values.
 */
export interface SdfData {
  map: string;
  size: Vec3;
  /** sRGB-authored 0..1. Absent = the material's colour, without a material an orange. */
  color?: [number, number, number];
  /** The id of a project file `materials/<id>.material.json`. Absent = none. */
  material?: string;
  /** This entity's values of the material's params, as `MeshData.params`. */
  params?: MeshParamOverrides;
  /** Absent = true: drawn. */
  enabled?: boolean;
}
/**
 * `grid`: the ground grid of the stage-3 views (SC02): lines on the entity's local y = 0 plane,
 * centred on its origin (the world matrix places it). Drawn while enabled.
 */
export interface GridData {
  enabled: boolean;
}
/**
 * `particles`: a VFX lane (v1 `vfxLane`). `lane` = the effect file it runs (`vfx/<lane>.vfx.json`),
 * or `free-particles` = the effect `freeParticles`. Every enabled entity runs particles of its own
 * while Stage 3 is open, placed by its Transform.
 */
export interface ParticlesData {
  lane: string;
  /** Absent = true. The lane is drawn only while an enabled entity references it (SC02). */
  enabled?: boolean;
  /**
   * This entity's values of the effect's live params (absent = the effect file's). Not writable by
   * scripts / timelines: they drive `vfx.<entity id>.<module>.<param>`.
   */
  params?: VfxParamOverrides;
  /** The lane's Throttle when it starts, 0..1 (absent = 0). Live param: `vfx.<entity id>.throttle`. */
  throttle?: number;
}
/** `ParticlesData.params`: `{"<module id>": {"<param>": value}}`. */
export type VfxParamOverrides = {
  [moduleId: string]: { [param: string]: number | boolean | string };
};

/**
 * C401 `camera` (default "Main Camera"): renders the Game view from its live virtual camera
 * (transform + lens), blending when the live one changes; it does not move by itself. `live` =
 * the virtual camera in use (an entity id; null or unusable = the first usable virtual camera in
 * hierarchy order, none = this camera's own transform and lens). `blend` = the default blend-in
 * seconds (a virtual camera's `blendIn: null` uses it). Lens: `fov` = vertical degrees.
 */
export interface CameraData {
  live: string | null;
  blend: number;
  fov: number;
  near: number;
  far: number;
}
/**
 * C401 `virtualCamera`: does not move by itself (placed by hand, or by an Orbit / Follow
 * component). Lens `fov` (vertical degrees) / `near` / `far`; `blendIn` = seconds the Camera takes
 * to blend to it (null = the Camera's `blend`). Absent `enabled` = on (off = not usable as live).
 */
export interface VirtualCameraData {
  enabled?: boolean;
  fov: number;
  near: number;
  far: number;
  blendIn: number | null;
}

/** The core primary types' data, by type id (typed reads: `primaryData(e, 'light')`). */
export interface PrimaryDataMap {
  camera: CameraData;
  virtualCamera: VirtualCameraData;
  mesh: MeshData;
  light: LightData;
  sdf: SdfData;
  grid: GridData;
  particles: ParticlesData;
}
/** The core primary type ids (extensions add theirs, e.g. `iphoneSource`). */
export type CorePrimaryType = keyof PrimaryDataMap;
export type LightKind = 'directional' | 'point' | 'spot';

// --- components -------------------------------------------------------------------------------

/**
 * SA01: one component of an entity. `id` is stable (unique within the entity; op paths address
 * the item by it), `type` a component type id (registry), `data` its plain JSON fields.
 */
export interface ComponentItem {
  id: string;
  type: string;
  data: JsonObject;
}

/**
 * C401 `orbit` (SpringArm-like): the entity's world pose orbits the target entity's world
 * position (null = the world origin) at `distance` metres, `yaw` degrees around +Y (0 = on the
 * target's +Z side) and `pitch` degrees above it, looking at the target. `yaw` / `pitch` /
 * `distance` may be params (MIDI / timeline / palette; the Game view's mouse drag writes them).
 * `lag` = smoothing time constant in seconds (0 = rigid).
 */
export interface OrbitComponent {
  target: string | null;
  distance: Animatable<number>;
  yaw: Animatable<number>;
  pitch: Animatable<number>;
  lag: number;
}
/**
 * C401 `follow`: the entity's world pose = the target's world pose x the entity's own local
 * transform (an offset; identity = exactly the target), position / rotation smoothed with these
 * time constants in seconds (0 = rigid). No target = the entity's own transform.
 */
export interface FollowComponent {
  target: string | null;
  positionLag: number;
  rotationLag: number;
}
export type ResolutionPreset = '720p' | '1080p' | '4K' | 'native';
/**
 * Legacy (v1, R411) output: kept as a component on migrated entities; nothing reads it (the render
 * resolution is the app's `render.resolution`, the game view renders from the Camera actor).
 */
export interface OutputComponent {
  /** Entity id of the camera that is rendered to this output. */
  camera: string | null;
  resolution: ResolutionPreset;
  /** Render scale in (0, 1]. */
  scale: number;
}
export interface ComponentDataMap {
  orbit: OrbitComponent;
  follow: FollowComponent;
  output: OutputComponent;
}

/** The sketch folder of SDF map files (`sketches/sdf/<file>`). */
export const SDF_MAP_SKETCH = 'sdf';
/** The map file of a new SDF object (created from the default text when missing). */
export const DEFAULT_SDF_MAP_FILE = 'sphere.glsl';
/** A map file name: `<name>.glsl`, name of letters, digits, `_` and `-` (no folders). */
export const SDF_MAP_FILE_RE = /^[A-Za-z0-9_-]{1,64}\.glsl$/;
export const isSdfMapFile = (v: unknown): v is string =>
  typeof v === 'string' && SDF_MAP_FILE_RE.test(v);
/**
 * R411: most distinct SDF map files a scene layer may reference. Each file is one watched sketch
 * file in the window that loads it, and main caps those at 16 per sketch
 * (`main/sketch-watch-limits.ts` MAX_FILES_PER_SKETCH; a test keeps this at or below it). The
 * engine also caps its slots at this number (host/sdf-maps.ts).
 */
export const MAX_SDF_MAP_FILES = 16;

/** A material id: the stem of `materials/<id>.material.json` (letters, digits, `_`, `-`). */
export const MATERIAL_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** The material of a mesh that names none. Its file is optional (absent = the built-in material). */
export const DEFAULT_MATERIAL_ID = 'default';
/**
 * M2b-1: most distinct material files the meshes of a scene layer may name. `default` is not
 * counted: adding a plain mesh or clearing a reference is never refused, so a host needs room for
 * this many + 1.
 */
export const MAX_MATERIAL_FILES = 16;

export interface Entity {
  id: string;
  name: string;
  /** Parent entity id, or null for a root. */
  parent: string | null;
  transform: Transform;
  /**
   * Components, in order (several of one type allowed; ids unique within the entity). V604: the
   * first of a registered primary type is the entity's role (none = an Empty).
   */
  components: ComponentItem[];
  /**
   * Where the entity was instantiated from (a prefab, decision 0014). Reserved: nothing sets or
   * reads it yet; absent = authored directly.
   */
  source?: string;
}

/**
 * SA02: the `prop.ref(Entity)` target (script.ts), a prop that picks an entity. A value sharing
 * its name with the `Entity` type, so a script reads `ref(Entity)`.
 */
export type EntityToken = { readonly kind: 'entity' };
export const Entity: EntityToken = Object.freeze({ kind: 'entity' as const });

export interface Scene {
  version: typeof SCENE_VERSION;
  entities: Entity[];
}
