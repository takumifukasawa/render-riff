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
export interface SdfComponent {
  /** Placeholder until stage 4c. */
  shape: 'sphere' | 'box';
  size: Vec3;
}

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
