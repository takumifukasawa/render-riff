/**
 * X1-3 (decision 0030 §4 C8): feature coverage. New renderer features carry a feature id: every
 * core component type either names the feature that gives it meaning (`ComponentTypeDef.feature`)
 * or is listed here as core (every target draws it), every lane effect has `vfx.effect.<name>`,
 * every editable slot has `slot:<id>`. Pure; the test feeds it the core registry and the app's
 * lane config.
 */
import { isFeatureId, laneEffectFeature, slotFeature } from './catalogue';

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
  /** The effects of the app's lane config. */
  laneEffects: readonly string[];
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
  for (const e of input.laneEffects)
    if (!isFeatureId(laneEffectFeature(e)))
      out.push(
        `lane effect ${e} has no feature ${laneEffectFeature(e)}: add it to packages/features catalogue.ts (LANE_EFFECTS) and to the webgpu profile`,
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
