/**
 * The single registration list of the built-in extensions (decision 0015 "Extensions": built in,
 * always on, no enable / disable). This is the ONE place the core reaches an extension: the
 * renderer through `renderer/src/scene/app-registry.ts` (scene store, mirror, editor panels,
 * stage-3 scene systems), main through `main/scene-registry.ts` (V6R01: scene files and saves
 * are validated with the extensions' types too). An extension imports the core, never the other
 * way round (docs/architecture.md "Scene registries"). Plain data only: no renderer / DOM import,
 * so main can load it (the panels / icons that draw a type stay in the renderer).
 */
import type { SceneRegistry } from '@render-riff/scene';
import { IPHONE_EXTENSION, registerIphoneExtension } from './iphone';

export const BUILT_IN_EXTENSIONS: readonly {
  id: string;
  register: (r: SceneRegistry) => void;
}[] = [{ id: IPHONE_EXTENSION, register: registerIphoneExtension }];

const registered = new WeakMap<SceneRegistry, Set<string>>();

/** Registers every built-in extension into `r` once (a second call does nothing). */
export function registerBuiltInExtensions(r: SceneRegistry): void {
  let done = registered.get(r);
  if (!done) registered.set(r, (done = new Set()));
  for (const x of BUILT_IN_EXTENSIONS) {
    if (done.has(x.id)) continue;
    x.register(r);
    done.add(x.id);
  }
}
