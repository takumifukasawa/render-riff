/**
 * X1-3 (decision 0030 §4 C8): feature coverage. New renderer features carry a feature id: every
 * core component type either names the feature that gives it meaning (`ComponentTypeDef.feature`)
 * or is listed here as core (every target draws it), every VFX module type an effect uses has
 * `vfx.module.<Module>` (G0d: effects are files, user effects included, so the module is the unit;
 * no per-effect id), every editable slot has `slot:<id>`. Pure; the test feeds it the core
 * registry and the module types of the built-in effect files.
 */
import { isFeatureId, slotFeature, vfxModuleFeature } from './catalogue';

/**
 * Core component types without a renderer feature: every export target draws (or reads) them.
 * A type here sets no `feature`.
 */
export const CORE_COMPONENT_TYPES: readonly string[] = [
  'mesh',
  'light',
  'grid',
  'camera',
  'virtualCamera',
  'orbit',
  'follow',
  'timelineDirector',
  'output',
];

export type CoverageInput = {
  /** The core-owned component types (`owner: 'core'`). */
  components: readonly { id: string; feature?: string }[];
  /** The VFX module types the effects use. */
  vfxModules: readonly string[];
  /** The editable slot ids. */
  slots: readonly string[];
};

/** Every coverage gap as a message naming the fix (empty = covered). */
export function featureCoverageProblems(
  input: CoverageInput,
  core: readonly string[] = CORE_COMPONENT_TYPES,
): string[] {
  const out: string[] = [];
  for (const c of input.components) {
    const isCore = core.includes(c.id);
    if (c.feature === undefined) {
      if (!isCore)
        out.push(
          `component type ${c.id} has no feature: set ComponentTypeDef.feature to a catalogue feature id, or list it in CORE_COMPONENT_TYPES when every target draws it`,
        );
      continue;
    }
    if (!isFeatureId(c.feature))
      out.push(
        `component type ${c.id} names unknown feature ${c.feature} (packages/features catalogue.ts)`,
      );
    if (isCore)
      out.push(
        `component type ${c.id} is in CORE_COMPONENT_TYPES and names feature ${c.feature}: keep one`,
      );
  }
  // A custom module file (`<name>.glsl`, G2a) is the project's code, not a catalogue module.
  for (const m of input.vfxModules)
    if (!m.endsWith('.glsl') && !isFeatureId(vfxModuleFeature(m)))
      out.push(
        `vfx module ${m} has no feature ${vfxModuleFeature(m)}: add it to VFX_MODULES in packages/features catalogue.ts (the webgpu profile lists them all)`,
      );
  for (const s of input.slots)
    if (!isFeatureId(slotFeature(s)))
      out.push(
        `slot ${s} has no feature ${slotFeature(s)}: add it to SLOT_IDS in packages/features catalogue.ts`,
      );
  const ids = new Set(input.components.map((c) => c.id));
  for (const id of core)
    if (!ids.has(id))
      out.push(`CORE_COMPONENT_TYPES lists ${id}, which is not a registered core component type`);
  return out;
}
