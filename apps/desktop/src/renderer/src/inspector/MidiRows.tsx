/**
 * Inspector MIDI section (U03; was midi/MidiPanel in the operator row): the device, one row per
 * slot (its default target param, the CC bound to it, a level meter and Learn: click, then move a
 * knob), reset to the default mapping, and the params that can be put on a slot
 * (midi/targets.config.json `bindable`). The MIDI input is on the output side (T411): this shows
 * its `midi.state` and sends `midi.learn` / `midi.resetMapping`.
 */
import { getEngineClient, useEngineEvent } from '../host/engine-client';
import { DEFAULT_MIDI_TARGETS, MIDI_BINDABLE_POST_TARGETS } from '../midi/targets';
import { Toggle, buttonClass } from './controls';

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
    <span className="text-vj-panel-fg truncate text-xs" data-slot="midi-device" title={device}>
      {device}
    </span>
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
      <span
        className="border-vj-control-border bg-vj-control-bg relative h-4 w-10 shrink-0 overflow-hidden rounded-sm border"
        title={`level ${v.toFixed(2)}`}
        data-testid={`midi-meter-${slot}`}
      >
        <span
          className="absolute inset-y-0 left-0 bg-emerald-400"
          style={{ width: `${Math.round(v * 100)}%` }}
        />
      </span>
      <span className="text-vj-panel-fg w-16 shrink-0 font-mono text-xs">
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
      <span
        className="text-vj-panel-fg-muted min-w-0 flex-1 basis-full truncate font-mono text-[11px]"
        title={target ?? 'unbound'}
      >
        {target ?? 'unbound'}
      </span>
    </>
  );
}

export function MidiResetControl() {
  return (
    <button
      type="button"
      data-testid="midi-reset"
      className={buttonClass()}
      title="Back to the default CC -> slot mapping"
      onClick={() => getEngineClient().send({ type: 'midi.resetMapping' })}
    >
      reset
    </button>
  );
}

/** Params that may be put on a slot (edit `slots` in midi/targets.config.json). */
export function MidiBindableList() {
  return (
    <ul
      className="text-vj-panel-fg max-h-40 w-full overflow-auto font-mono text-[11px]"
      data-testid="midi-bindable"
      title="Bindable: put one on a slot in midi/targets.config.json (slots)"
    >
      {MIDI_BINDABLE_POST_TARGETS.map((id) => (
        <li key={id}>{id}</li>
      ))}
    </ul>
  );
}
