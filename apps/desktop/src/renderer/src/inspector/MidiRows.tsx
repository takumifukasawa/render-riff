/**
 * Inspector MIDI section (U03; was midi/MidiPanel in the operator row): the device, one row per
 * slot (its default target param, the CC bound to it, a level meter and Learn: click, then move a
 * knob), reset to the default mapping, and the params that can be put on a slot
 * (midi/targets.config.json `bindable`). The MIDI input is on the output side (T411): this shows
 * its `midi.state` and sends `midi.learn` / `midi.resetMapping`.
 */
import { getEngineClient, useEngineEvent } from '../host/engine-client';
import { DEFAULT_MIDI_TARGETS, MIDI_BINDABLE_TARGETS } from '../midi/targets';
import { Button, ScrollArea, Tooltip } from '../kit';
import { Toggle } from './controls';

export function MidiDeviceControl() {
  const state = useEngineEvent('midi.state');
  const device = !state
    ? '-'
    : state.status === 'unavailable'
      ? 'MIDI unavailable'
      : state.devices.length === 0
        ? 'no device'
        : state.devices.map((d) => d.name).join(', ');
  return (
    <Tooltip text={device}>
      <span className="rr-readout rr-truncate" data-slot="midi-device">
        {device}
      </span>
    </Tooltip>
  );
}

export function MidiSlotControl({ slot }: { slot: number }) {
  const state = useEngineEvent('midi.state');
  const v = state?.slots[slot] ?? 0;
  const learning = state?.learning === slot;
  const b = state?.mapping[slot];
  const target = DEFAULT_MIDI_TARGETS[slot] ?? null;
  return (
    <>
      <Tooltip text={`level ${v.toFixed(2)}`}>
        <span className="rr-meter" data-testid={`midi-meter-${slot}`}>
          <span className="rr-meter-fill" style={{ width: `${Math.round(v * 100)}%` }} />
        </span>
      </Tooltip>
      <span className="rr-readout rr-readout-slot">
        {b ? `ch${b.channel + 1} cc${b.cc}` : 'no CC'}
      </span>
      <Toggle
        on={learning}
        testId={`midi-learn-${slot}`}
        title={`Learn slot ${slot + 1}: click, then move a knob${learning ? ' (learning; click to cancel)' : ''}`}
        onClick={() => getEngineClient().send({ type: 'midi.learn', slot: learning ? null : slot })}
      >
        {learning ? 'learning' : 'learn'}
      </Toggle>
      <Tooltip text={target ?? 'unbound'}>
        <span className="rr-readout rr-readout-muted rr-truncate rr-grow-line">
          {target ?? 'unbound'}
        </span>
      </Tooltip>
    </>
  );
}

export function MidiResetControl() {
  return (
    <Button
      data-testid="midi-reset"
      tip="Back to the default CC -> slot mapping"
      onClick={() => getEngineClient().send({ type: 'midi.resetMapping' })}
    >
      reset
    </Button>
  );
}

/** Params that may be put on a slot (edit `slots` in midi/targets.config.json). */
export function MidiBindableList() {
  return (
    <Tooltip text="Bindable: put one on a slot in midi/targets.config.json (slots)">
      <ScrollArea className="rr-bindable" data-testid="midi-bindable">
        <ul className="rr-readout">
          {MIDI_BINDABLE_TARGETS.map((id) => (
            <li key={id}>{id}</li>
          ))}
        </ul>
      </ScrollArea>
    </Tooltip>
  );
}
