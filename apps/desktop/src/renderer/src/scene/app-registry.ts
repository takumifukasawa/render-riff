/**
 * The app's scene registry (A401): `@render-riff/scene` `sceneRegistry` (core types) with the
 * built-in extensions registered (shared/extensions/index.ts; main registers them too:
 * main/scene-registry.ts). Importing this module registers them, so
 * every module that validates, edits or renders scene entities imports `appSceneRegistry` from
 * here (scene store, mirror, stage-3 scene systems, hierarchy / inspector); both windows do.
 */
import { sceneRegistry, type SceneRegistry } from '@render-riff/scene';
import { registerBuiltInExtensions } from '../../../shared/extensions';

registerBuiltInExtensions(sceneRegistry);

export const appSceneRegistry: SceneRegistry = sceneRegistry;
