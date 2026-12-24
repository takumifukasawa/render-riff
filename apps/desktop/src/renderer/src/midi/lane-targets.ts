/**
 * G1d / G-R2: the MIDI slot targets for the running VFX lanes. A default `vfx.<effect>.*` target
 * from before lanes were scene entities follows the lane entity that runs the effect
 * (`rewriteVfxParamIds`); one that cannot follow stays as it is and comes back as a warning
 * ("MIDI slot <n>: ...", counted from 1 as in the MIDI panel). VM1: an assignment of the project's own (`custom`) names one entity: it
 * never moves to another one, and drives nothing while that entity runs no lane. Pure: the
 * output's stage-3 view binds these (`stage3-runtime.ts`), and the editor shows the same rewrite
 * from the HUD tick's lanes (`use-midi-targets.ts`).
 */
import { laneOfEffectId } from '@render-riff/features';
import { FREE_PARTICLES_LANE, legacyVfxLaneEntity, rewriteVfxParamIds } from '@render-riff/scene';

/** A lane as these functions need it: lane id = entity id, the effect it runs. */
export type MidiLane = { readonly id: string; readonly effect: string };

/** `vfx.<entity id>.<param>` -> its two parts (null: not a VFX param). */
export function vfxTargetOf(id: string): { entity: string; param: string } | null {
  if (!id.startsWith('vfx.')) return null;
  const dot = id.indexOf('.', 4);
  return dot < 0 ? null : { entity: id.slice(4, dot), param: id.slice(dot + 1) };
}

/** A live param of a project file: `material.<id>.<param>` or `post.<id>.<param>`. */
export const isFileParam = (id: string): boolean => /^(material|post)\./.test(id);

export function midiTargetsForLanes<L extends MidiLane>(
  targets: readonly (string | null)[],
  lanes: readonly L[],
  custom: readonly boolean[] = [],
): { targets: (string | null)[]; warnings: string[] } {
  const scene = {
    entities: lanes.map((i) => legacyVfxLaneEntity(i.id, laneOfEffectId(i.effect), i.id)),
  };
  const warnings: string[] = [];
  const out = targets.map((t, slot) => {
    if (t === null) return t;
    if (custom[slot]) {
      const x = vfxTargetOf(t)?.entity;
      if (x === undefined || x === FREE_PARTICLES_LANE || lanes.some((l) => l.id === x)) return t;
      warnings.push(`MIDI slot ${slot + 1}: ${t}: no entity "${x}" runs a VFX lane in this scene`);
      return null;
    }
    const r = rewriteVfxParamIds([t], scene, { freeParticles: true });
    for (const w of r.warnings) warnings.push(`MIDI slot ${slot + 1}: ${w}`);
    return r.ids[0]!;
  });
  return { targets: out, warnings };
}

/**
 * The targets the editor shows: as they are while no stage-3 lanes are known (the view is closed),
 * else the defaults rewritten for those lanes. A project's own assignment is always shown as it is.
 */
export function shownMidiTargets(
  targets: readonly (string | null)[],
  lanes: readonly MidiLane[] | null | undefined,
  custom: readonly boolean[] = [],
): readonly (string | null)[] {
  if (!lanes) return targets;
  return midiTargetsForLanes(targets, lanes, custom).targets.map((t, i) =>
    custom[i] ? targets[i]! : t,
  );
}
