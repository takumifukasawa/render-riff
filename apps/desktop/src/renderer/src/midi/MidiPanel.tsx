import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { getMidi } from './index';

/** Operator MIDI panel: device list, learn (click slot, move a knob), 16 slot meters. */
export function MidiPanel() {
  const midi = getMidi();
  const state = useSyncExternalStore(
    (cb) => midi.subscribe(cb),
    () => midi.getState(),
  );
  const [values, setValues] = useState<readonly number[]>(() => Array.from(midi.slots));
  const raf = useRef(0);
  useEffect(
    () =>
      midi.onMidiSlots((s) => {
        cancelAnimationFrame(raf.current);
        raf.current = requestAnimationFrame(() => setValues(Array.from(s)));
      }),
    [midi],
  );
  const device =
    state.status === 'unavailable'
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
          const learning = state.learning === i;
          const b = state.mapping[i];
          return (
            <button
              key={i}
              type="button"
              aria-pressed={learning}
              title={`slot ${i}: ${b ? `ch${b.channel + 1} cc${b.cc}` : 'unbound'}${learning ? ' (learning)' : ''}`}
              className={`relative h-5 w-2 overflow-hidden rounded-sm ${learning ? 'bg-amber-500' : 'bg-neutral-800'}`}
              onClick={() => (learning ? midi.cancelLearn() : midi.startLearn(i))}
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
        onClick={() => midi.resetMapping()}
      >
        reset
      </button>
    </div>
  );
}
