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
  color: [number, number, number];
}
export interface LightComponent {
  kind: 'directional' | 'point';
  color: [number, number, number];
  intensity: Animatable<number>;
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
  /** Lane id in the vfx lane config. */
  lane: string;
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
}
export type ComponentType = keyof ComponentMap;
export const COMPONENT_TYPES: readonly ComponentType[] = [
  'mesh',
  'light',
  'camera',
  'output',
  'vfxLane',
  'sdf',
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
