/**
 * G1d / G-R2: the MIDI slot targets for the running VFX lanes. A `vfx.<effect>.*` target from
 * before lanes were scene entities follows the lane entity that runs the effect
 * (`rewriteVfxParamIds`); one that cannot follow stays as it is and comes back as a warning
 * ("MIDI slot <n>: ..."). Pure: the output's stage-3 view binds these (`stage3-runtime.ts`), and
 * the editor's MIDI rows show the same rewrite from the HUD tick's lanes (`MidiRows.tsx`).
 */
import { laneOfEffectId } from '@render-riff/features';
import { legacyVfxLaneEntity, rewriteVfxParamIds } from '@render-riff/scene';

/** A lane as these functions need it: lane id = entity id, the effect it runs. */
export type MidiLane = { readonly id: string; readonly effect: string };

export function midiTargetsForLanes<L extends MidiLane>(
  targets: readonly (string | null)[],
  lanes: readonly L[],
): { targets: (string | null)[]; warnings: string[] } {
  const scene = {
    entities: lanes.map((i) => legacyVfxLaneEntity(i.id, laneOfEffectId(i.effect), i.id)),
  };
  const warnings: string[] = [];
  const out = targets.map((t, slot) => {
    if (t === null) return t;
    const r = rewriteVfxParamIds([t], scene, { freeParticles: true });
    for (const w of r.warnings) warnings.push(`MIDI slot ${slot}: ${w}`);
    return r.ids[0]!;
  });
  return { targets: out, warnings };
}

/**
 * The targets the editor shows: the defaults while no stage-3 lanes are known (the view is
 * closed), else the defaults rewritten for those lanes.
 */
export function shownMidiTargets(
  defaults: readonly (string | null)[],
  lanes: readonly MidiLane[] | null | undefined,
): readonly (string | null)[] {
  return lanes ? midiTargetsForLanes(defaults, lanes).targets : defaults;
}
