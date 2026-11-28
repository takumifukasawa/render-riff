/**
 * Scene state (decision 0011 #21): a flat, plain-JSON entity list. No functions, no GPU objects.
 * Behaviour lives in `behaviour.ts` and is never serialized. Values that animate / are tweakable
 * are referenced by `<namespace>.<id>` param ids (packages/params `ParamRegistry`) as plain strings.
 */
export const SCENE_VERSION = 1 as const;

export type Vec3 = [number, number, number];
/** Quaternion x, y, z, w. */
export type Quat = [number, number, number, number];

/** `<namespace>.<id>`: a global param id. */
export type ParamRef = string;
/** A literal or a reference to a param. */
export type Animatable<T> = T | { param: ParamRef };

export interface Transform {
  t: Vec3;
  r: Quat;
  s: Vec3;
}

export interface MeshComponent {
  primitive: 'cube';
  /** sRGB-authored 0..1 (like a colour picker); renderers linearise it. */
  color: [number, number, number];
}
export interface LightComponent {
  kind: 'directional' | 'point';
  color: [number, number, number];
  intensity: Animatable<number>;
  /**
   * T415: a directional light may cast the shadow map's shadow (the first directional light with
   * it on does; one map, CSM later). Absent = true. Point lights ignore it (no point shadows yet).
   */
  castShadows?: boolean;
}
export interface CameraComponent {
  /** Vertical field of view, radians. */
  fov: Animatable<number>;
  near: number;
  far: number;
  /** `game`: drives the output; `scene`: the editor / free view camera. */
  role: 'game' | 'scene';
}
export type ResolutionPreset = '720p' | '1080p' | '4K' | 'native';
export interface OutputComponent {
  /** Entity id of the camera that is rendered to this output. */
  camera: string | null;
  resolution: ResolutionPreset;
  /** Render scale in (0, 1]. */
  scale: number;
}
export interface VfxLaneComponent {
  /**
   * Lane id: a lane of the vfx lane config (`pointcloud`, ...) or `free-particles` (the stage-1
   * particles drawn in the stage-3 views, SC02).
   */
  lane: string;
  /** Absent = true. The lane is drawn only while an enabled entity references it (SC02). */
  enabled?: boolean;
}
/**
 * The ground grid of the stage-3 views (SC02): lines on the entity's local y = 0 plane, centred on
 * its origin (the world matrix places it). Drawn while enabled.
 */
export interface GridComponent {
  enabled: boolean;
}
/**
 * The capture source (SC02): the phone's RGB + depth background, its frustum gizmo and depth
 * test points. Drawn while enabled. The transform is not used yet (the capture pose is in ARKit
 * world coordinates).
 */
export interface CaptureSourceComponent {
  enabled: boolean;
}
/**
 * T416: an object-space raymarched SDF object (decision 0014 Q20: entities reference shader
 * files). `map` names its `float map(vec3 p)` GLSL file in the sketch folder `sdf/`
 * (`sketches/sdf/<map>`, e.g. `sphere.glsl`; one compiled pipeline per file, shared by every
 * entity that references it). `size` = the proxy box's half extents in object units (the march
 * runs only inside it; the transform scales / places it). `color` is sRGB-authored like
 * `mesh.color`.
 */
export interface SdfComponent {
  map: string;
  size: Vec3;
  color: [number, number, number];
  /** Absent = true: drawn. */
  enabled?: boolean;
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

export interface ComponentMap {
  mesh: MeshComponent;
  light: LightComponent;
  camera: CameraComponent;
  output: OutputComponent;
  vfxLane: VfxLaneComponent;
  sdf: SdfComponent;
  grid: GridComponent;
  captureSource: CaptureSourceComponent;
}
export type ComponentType = keyof ComponentMap;
export const COMPONENT_TYPES: readonly ComponentType[] = [
  'mesh',
  'light',
  'camera',
  'output',
  'vfxLane',
  'sdf',
  'grid',
  'captureSource',
];

export interface Entity {
  id: string;
  name: string;
  /** Parent entity id, or null for a root. */
  parent: string | null;
  transform: Transform;
  components: { [K in ComponentType]?: ComponentMap[K] };
  /**
   * Where the entity was instantiated from (a prefab, decision 0014). Reserved: nothing sets or
   * reads it yet; absent = authored directly.
   */
  source?: string;
}

export interface Scene {
  version: typeof SCENE_VERSION;
  entities: Entity[];
}
