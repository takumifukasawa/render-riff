/**
 * The iPhone extension's scene types (decision 0015 "Extensions"): plain data registered into the
 * scene registry, imported by both windows (editor: hierarchy / inspector / Add menu; output:
 * validation and which systems run). It imports the core (`@render-riff/scene`); the core reaches
 * it only through the registration list (`extensions/index.ts`).
 *
 * - iPhone Source (`iphoneSource`, v1 `captureSource`): the phone's RGB + depth background, its
 *   frustum gizmo and depth test points, drawn while enabled (`systems: ['capture']`; the
 *   transform is not used yet: the capture pose is in ARKit world coordinates).
 * - iPhone Camera comes with task C401.
 */
import {
  DEFAULT_ENTITY_IDS,
  IPHONE_SOURCE_ACTOR,
  registerActorType,
  registerAddPreset,
  type SceneRegistry,
} from '@render-riff/scene';

export const IPHONE_EXTENSION = 'iphone';

/** `iphoneSource` actor data. */
export type IphoneSourceData = { enabled: boolean };

export function registerIphoneExtension(r: SceneRegistry): void {
  registerActorType(r, {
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
    actor: IPHONE_SOURCE_ACTOR,
    defaultId: DEFAULT_ENTITY_IDS.captureSource,
  });
}
