/**
 * The tempo controls' slots in the Timeline toolbar (CA0 seam, decision 0037 §4.1 / §4.3). The edit
 * bar draws both at a fixed place after Remove (before the conditional Rebind), so the track
 * buttons and their pickers keep their place:
 * - `TempoSlot`: the Tempo button (`128 BPM` / `No tempo`) and its popover. Empty until the tempo
 *   task (F2 slice C) lands.
 * - `TimeUnitSlot`: the one Frames | Beats switch (kit `TimelineUnitToggle`) for the ruler unit and
 *   the snap target, enabled only with a tempo. Empty until the tempo task lands.
 */
import type { ReactNode } from 'react';
import type { TimelineAsset } from '@render-riff/timeline';
import type { EditTarget } from './edit-target';

/** What both slots get from the edit bar. */
export type TempoSlotProps = {
  asset: TimelineAsset;
  target: EditTarget;
  tpf: number;
  playheadTick: () => number;
  report: (problem: string | null) => void;
};

/** Why Beats is disabled (the tempo task's TimeUnitSlot passes it to `TimelineUnitToggle`). */
export const NO_TEMPO_TIP = 'Set a tempo to use beats';

export const TempoSlot: (p: TempoSlotProps) => ReactNode = () => null;

/**
 * CA0: empty. Drawing the disabled switch now would narrow the toolbar's info slot and move
 * `+ Track` (and the picker anchored to it) for every user before beats exist; the tempo task
 * draws `TimelineUnitToggle` here together with the Tempo button.
 */
export const TimeUnitSlot: (p: TempoSlotProps) => ReactNode = () => null;
