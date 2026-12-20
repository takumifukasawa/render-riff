/**
 * The iPhone extension's scene types (decision 0015 "Extensions"): plain data registered into the
 * scene registry, imported by both windows (editor: hierarchy / inspector / Add menu; output:
 * validation and which systems run). It imports the core (`@render-riff/scene`); the core reaches
 * it only through the registration list (`shared/extensions/index.ts`).
 *
 * - iPhone Source (`iphoneSource`, v1 `captureSource`): the phone's RGB + depth background, its
 *   frustum gizmo and depth test points, drawn while enabled (`systems: ['capture']`; the
 *   transform is not used yet: the capture pose is in ARKit world coordinates).
 * - iPhone Camera (`iphoneCamera`, C401, decision 0015 "Cameras"): a virtual camera whose pose
 *   and lens are the capture's (`camera: 'capture'`): the output writes its transform from the
 *   phone pose every frame (runtime only, never saved; `driven: 'capture'`: the inspector shows
 *   "Driven by capture", transform read-only). It composites with the real image. Usable as the
 *   Camera's live only while enabled, the capture system is on and frames arrive.
 */
import {
  defaultIphoneCameraData,
  DEFAULT_ENTITY_IDS,
  IPHONE_CAMERA_ACTOR,
  IPHONE_SOURCE_ACTOR,
  registerAddPreset,
  registerComponentType,
  type SceneRegistry,
} from '@render-riff/scene';

export const IPHONE_EXTENSION = 'iphone';

/** `iphoneSource` (primary component) data. */
export type IphoneSourceData = { enabled: boolean };
/** `iphoneCamera` (primary component) data: `blendIn` = seconds the Camera takes to blend to it (null = its). */
export type IphoneCameraData = { enabled: boolean; blendIn: number | null };

export function registerIphoneExtension(r: SceneRegistry): void {
  // S401: Add > Input > iPhone adds the Source and the Camera together (the default scene has
  // neither). The members stay in the menu too (Input > iPhone Source, Camera > iPhone Camera).
  registerAddPreset(r, {
    id: 'iphone',
    label: 'iPhone',
    group: 'Input',
    owner: IPHONE_EXTENSION,
    component: IPHONE_SOURCE_ACTOR,
    members: ['iphone-source', 'iphone-camera'],
  });
  registerComponentType(r, {
    primary: true,
    addable: true,
    id: IPHONE_SOURCE_ACTOR,
    label: 'iPhone Source',
    icon: 'iphone',
    owner: IPHONE_EXTENSION,
    defaultData: () => ({ enabled: true }),
    validate: (d) => (typeof d['enabled'] === 'boolean' ? null : 'enabled must be a boolean'),
    systems: ['capture'],
  });
  registerAddPreset(r, {
    id: 'iphone-source',
    label: 'iPhone Source',
    group: 'Input',
    owner: IPHONE_EXTENSION,
    component: IPHONE_SOURCE_ACTOR,
    defaultId: DEFAULT_ENTITY_IDS.captureSource,
  });
  registerComponentType(r, {
    primary: true,
    addable: true,
    id: IPHONE_CAMERA_ACTOR,
    label: 'iPhone Camera',
    icon: 'iphone-camera',
    owner: IPHONE_EXTENSION,
    camera: 'capture',
    driven: 'capture',
    defaultData: () => defaultIphoneCameraData(),
    validate: (d) => {
      if (typeof d['enabled'] !== 'boolean') return 'enabled must be a boolean';
      const b = d['blendIn'];
      return b === null || (typeof b === 'number' && Number.isFinite(b) && b >= 0)
        ? null
        : 'blendIn must be seconds >= 0 or null';
    },
  });
  registerAddPreset(r, {
    id: 'iphone-camera',
    label: 'iPhone Camera',
    group: 'Camera',
    owner: IPHONE_EXTENSION,
    component: IPHONE_CAMERA_ACTOR,
    defaultId: DEFAULT_ENTITY_IDS.iphoneCamera,
  });
}
