/**
 * The tempo controls' slots in the Timeline toolbar (CA0 seam, decision 0037 §4.1 / §4.3). The edit
 * bar draws both at a fixed place after Duration, so nothing after them moves when they fill in:
 * - `TempoSlot`: the Tempo button (`128 BPM` / `No tempo`) and its popover. Empty until the tempo
 *   task (F2 slice C) lands.
 * - `TimeUnitSlot`: the one Frames | Beats switch for the ruler unit and the snap target, enabled
 *   only with a tempo. CA0: Frames, disabled (no timeline has a tempo yet).
 */
import type { ReactNode } from 'react';
import type { TimelineAsset } from '@render-riff/timeline';
import { TimelineUnitToggle } from '../kit';
import type { EditTarget } from './edit-target';

/** What both slots get from the edit bar. */
export type TempoSlotProps = {
  asset: TimelineAsset;
  target: EditTarget;
  tpf: number;
  playheadTick: () => number;
  report: (problem: string | null) => void;
};

/** Why Beats is disabled. */
export const NO_TEMPO_TIP = 'Set a tempo to use beats';

const noop = () => {};

export const TempoSlot: (p: TempoSlotProps) => ReactNode = () => null;

export const TimeUnitSlot: (p: TempoSlotProps) => ReactNode = () => (
  <TimelineUnitToggle
    unit="frames"
    onUnit={noop}
    disabled
    disabledTip={NO_TEMPO_TIP}
    testId="timeline-time-unit"
  />
);
