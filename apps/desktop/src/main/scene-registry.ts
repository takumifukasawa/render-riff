/**
 * V6R01: main's scene registry = `@render-riff/scene` `sceneRegistry` (core types) with the
 * built-in extensions' scene types registered (shared/extensions), as the renderer's
 * `scene/app-registry.ts` does. Every main module that parses, validates or edits scenes imports
 * this module for its side effect, so a scene file or save is checked with the same types as in
 * the windows (the one-primary rule, the extensions' data validation).
 */
import { sceneRegistry, type SceneRegistry } from '@render-riff/scene';
import { registerBuiltInExtensions } from '../shared/extensions';

registerBuiltInExtensions(sceneRegistry);

export const mainSceneRegistry: SceneRegistry = sceneRegistry;
