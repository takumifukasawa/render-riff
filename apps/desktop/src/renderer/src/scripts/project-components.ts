/**
 * SB03 (decision 0022 C / E): the project's script component types in a window's scene registry.
 * The output window registers them right after it loads a generation (before it tells the editor),
 * the editor when `scripts.state` arrives (host/editor-boot.ts), so both windows' op appliers,
 * validation and Keep after Stop know the same types. Labels are the export names (`Spin`).
 *
 * Plain data + functions.
 */
import {
  syncProjectComponentTypes,
  type ProjectComponentSchema,
  type SceneRegistry,
} from '@render-riff/scene';
import type { ScriptComponentSchema } from '../host/protocol';

/** The registry schema of `scripts.state` components (label = the export name). */
export function projectSchemasOf(
  components: readonly ScriptComponentSchema[],
): ProjectComponentSchema[] {
  return components.map((c) => ({
    id: c.id,
    label: c.exportName === 'default' ? c.id : c.exportName,
    props: c.props,
  }));
}

/** Registers / replaces / removes the project types of `r`; true when the registry changed. */
export function syncProjectComponents(
  r: SceneRegistry,
  components: readonly ScriptComponentSchema[],
): boolean {
  const { changed, skipped } = syncProjectComponentTypes(r, projectSchemasOf(components));
  for (const id of skipped)
    console.warn(`[scripts] component ${id}: the id is taken by a built-in type (not registered)`);
  return changed;
}
