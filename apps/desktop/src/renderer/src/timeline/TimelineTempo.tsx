/**
 * The tempo controls of the Timeline toolbar (decision 0037 §4.1 / §4.3, F2 slice C). They sit
 * between the file name and the info text: the info is the toolbar's flex slot, so what is drawn
 * right of it (`+ Track` and its picker, `+ Key`, ...) keeps its place however wide these two are.
 * - `TempoSlot`: the Tempo button (`128 BPM` / `No tempo`, a fixed-width slot) and its popover:
 *   BPM, beats per bar, the offset of bar 1 beat 1 (frames), "Beat 1 at playhead", Remove tempo.
 *   Every change is one undo step (a drag one replace transaction).
 * - `TimeUnitSlot`: the one Frames | Beats switch (kit `TimelineUnitToggle`) for the ruler unit and
 *   the editing snap, enabled only with a tempo.
 */
import { useRef, useState } from 'react';
import type { TimelineAsset } from '@render-riff/timeline';
import { Button, FieldRow, NumberField, Popover, rectOf, TimelineUnitToggle } from '../kit';
import type { EditTarget } from './edit-target';
import {
  beatOneAtOps,
  DEFAULT_TEMPO_BPM,
  setTempoOps,
  tempoBeatsPerBarOps,
  tempoBpmOps,
  tempoOffsetFramesOps,
  tempoText,
} from './tempo-ops';
import type { NumberEdit } from './TimelineDetail';
import { setTimeUnit, timeUnitFor, useTimeUnit } from './time-unit';

/** What both slots get from the panel. */
export type TempoSlotProps = {
  asset: TimelineAsset;
  /** The document being edited (null: read-only here). */
  target: EditTarget | null;
  tpf: number;
  playheadTick: () => number;
  report: (problem: string | null) => void;
  numberEdit: NumberEdit;
};

/** Why Beats is disabled. */
export const NO_TEMPO_TIP = 'Set a tempo to use beats';
const READ_ONLY_TIP = 'This timeline is read-only here';

export function TempoSlot({
  asset,
  target,
  tpf,
  playheadTick,
  report,
  numberEdit,
}: TempoSlotProps) {
  const btn = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<ReturnType<typeof rectOf> | null>(null);
  const tempo = asset.tempo;
  const apply = (ops: ReturnType<typeof setTempoOps>, label: string) => {
    if (ops.length > 0 && target) report(target.apply(ops, label));
  };
  const close = (refocus: boolean) => {
    setAnchor(null);
    if (refocus) btn.current?.focus();
  };
  return (
    <>
      <span className="rr-tl-tempo">
        <Button
          ref={btn}
          size="sm"
          data-testid="timeline-tempo"
          aria-haspopup="dialog"
          aria-expanded={anchor !== null}
          disabled={!target}
          tip={target ? 'Tempo: BPM, bar length and where bar 1 starts' : READ_ONLY_TIP}
          onClick={() => (anchor ? close(false) : btn.current && setAnchor(rectOf(btn.current)))}
        >
          {tempoText(tempo)}
        </Button>
      </span>
      {anchor && target && (
        <Popover
          anchor={anchor}
          aria-label="Tempo"
          testId="timeline-tempo-popover"
          ignoreRef={btn}
          onClose={close}
        >
          <FieldRow label="BPM">
            <NumberField
              label="BPM"
              testId="timeline-tempo-bpm"
              value={tempo?.bpm ?? DEFAULT_TEMPO_BPM}
              step={0.1}
              precision={2}
              {...numberEdit('Tempo BPM', (doc, v) => tempoBpmOps(doc, v))}
            />
          </FieldRow>
          <FieldRow label="Beats per bar">
            <NumberField
              label="Beats per bar"
              testId="timeline-tempo-beats-per-bar"
              value={tempo?.beatsPerBar ?? 4}
              step={0.05}
              precision={0}
              disabled={!tempo}
              {...numberEdit('Tempo beats per bar', (doc, v) => tempoBeatsPerBarOps(doc, v))}
            />
          </FieldRow>
          <FieldRow label="Bar 1 at (frames)">
            <NumberField
              label="Bar 1 offset (frames)"
              testId="timeline-tempo-offset"
              value={(tempo?.offset ?? 0) / tpf}
              step={0.1}
              precision={2}
              disabled={!tempo}
              {...numberEdit('Tempo offset', (doc, v) => tempoOffsetFramesOps(doc, v, tpf))}
            />
          </FieldRow>
          <div className="rr-popover-buttons">
            <Button
              size="sm"
              data-testid="timeline-tempo-at-playhead"
              disabled={!tempo}
              tip={tempo ? 'Bar 1 beat 1 on the playhead' : NO_TEMPO_TIP}
              onClick={() => apply(beatOneAtOps(asset, playheadTick()), 'Beat 1 at playhead')}
            >
              Beat 1 at playhead
            </Button>
            <Button
              size="sm"
              data-testid="timeline-tempo-remove"
              disabled={!tempo}
              tip={tempo ? 'Remove the tempo (the grid, Beats and the beat snap go)' : NO_TEMPO_TIP}
              onClick={() => {
                apply(setTempoOps(asset, null), 'Remove tempo');
                setTimeUnit('frames');
                close(true);
              }}
            >
              Remove tempo
            </Button>
          </div>
        </Popover>
      )}
    </>
  );
}

export function TimeUnitSlot({ asset }: TempoSlotProps) {
  useTimeUnit(); // re-render on a change
  const has = asset.tempo !== undefined;
  return (
    <TimelineUnitToggle
      unit={timeUnitFor(asset)}
      onUnit={setTimeUnit}
      disabled={!has}
      disabledTip={NO_TEMPO_TIP}
      testId="timeline-unit"
    />
  );
}
