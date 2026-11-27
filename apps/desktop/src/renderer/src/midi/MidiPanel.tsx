import { getEngineClient, useEngineEvent } from '../host/engine-client';

/**
 * Operator MIDI panel (editor window): device list, learn (click slot, move a knob), 16 slot
 * meters. The MIDI input itself is on the output side (T411); this panel shows its `midi.state`
 * and sends `midi.learn` / `midi.resetMapping`.
 */
export function MidiPanel() {
  const state = useEngineEvent('midi.state');
  const send = getEngineClient().send;
  const values = state?.slots ?? Array.from({ length: 16 }, () => 0);
  const device = !state
    ? 'MIDI: -'
    : state.status === 'unavailable'
      ? 'MIDI unavailable'
      : state.devices.length === 0
        ? 'no device'
        : state.devices.map((d) => d.name).join(', ');
  return (
    <div
      className="flex items-center gap-2"
      data-slot="midi"
      title="Click a slot, then move a knob"
    >
      <span className="opacity-80" data-slot="midi-device">
        MIDI: {device}
      </span>
      <div className="flex items-end gap-0.5">
        {values.map((v, i) => {
          const learning = state?.learning === i;
          const b = state?.mapping[i];
          return (
            <button
              key={i}
              type="button"
              aria-pressed={learning}
              title={`slot ${i}: ${b ? `ch${b.channel + 1} cc${b.cc}` : 'unbound'}${learning ? ' (learning)' : ''}`}
              className={`relative h-5 w-2 overflow-hidden rounded-sm ${learning ? 'bg-amber-500' : 'bg-neutral-800'}`}
              onClick={() => send({ type: 'midi.learn', slot: learning ? null : i })}
            >
              <span
                className="absolute inset-x-0 bottom-0 bg-emerald-400"
                style={{ height: `${Math.round(v * 100)}%` }}
              />
            </button>
          );
        })}
      </div>
      <button
        type="button"
        className="rounded bg-neutral-800 px-1 py-0.5"
        onClick={() => send({ type: 'midi.resetMapping' })}
      >
        reset
      </button>
    </div>
  );
}
