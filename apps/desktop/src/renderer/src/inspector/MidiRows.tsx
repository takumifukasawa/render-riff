/**
 * Inspector MIDI section (U03; was midi/MidiPanel in the operator row): the device, one row per
 * slot (its target param: the default, rewritten for the running stage-3 lanes, G-R2; the CC bound to it, a level meter and Learn: click, then move a
 * knob), reset to the default mapping, and the params that can be put on a slot
 * (midi/targets.config.json `bindable`). The MIDI input is on the output side (T411): this shows
 * its `midi.state` and sends `midi.learn` / `midi.resetMapping`.
 */
import { useMemo, useState } from 'react';
import { getEngineClient, useEngineEvent } from '../host/engine-client';
import {
  DEFAULT_MIDI_KEYMAP,
  parseMidiKeymapText,
  serializeMidiKeymap,
  summarizeMidiKeymap,
} from '../midi/keymap';
import { getKeymapPrefsStore, setKeymapPrefs, useKeymapPrefs } from '../midi/keymap-prefs';
import { shownMidiTargets, type MidiLane } from '../midi/lane-targets';
import { DEFAULT_MIDI_TARGETS, MIDI_BINDABLE_TARGETS } from '../midi/targets';
import { Button, ScrollArea, TextField, Tooltip } from '../kit';
import { PressButton, Toggle } from './controls';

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

/**
 * G-R2 (plan f4-node-graph G1d): the slot targets as the output binds them: the defaults rewritten
 * for the stage-3 lanes of the HUD tick (lane id = entity id, so after "Duplicate as…" a
 * `vfx.<effect>.*` default names the entity's param). The defaults while stage 3 is closed.
 */
function useShownMidiTargets(): readonly (string | null)[] {
  const lanes = useEngineEvent('hud.tick')?.stage3?.lanes;
  // the tick comes several times a second: rewrite only when the lanes change
  const key = lanes ? JSON.stringify(lanes.map((l) => [l.id, l.effect])) : null;
  return useMemo(() => {
    const parsed: MidiLane[] | null =
      key === null
        ? null
        : (JSON.parse(key) as [string, string][]).map(([id, effect]) => ({ id, effect }));
    return shownMidiTargets(DEFAULT_MIDI_TARGETS, parsed);
  }, [key]);
}

export function MidiSlotControl({ slot }: { slot: number }) {
  const state = useEngineEvent('midi.state');
  const v = state?.slots[slot] ?? 0;
  const learning = state?.learning === slot;
  const b = state?.mapping[slot];
  const target = useShownMidiTargets()[slot] ?? null;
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
      <PressButton
        on={learning}
        testId={`midi-learn-${slot}`}
        title={`Learn slot ${slot + 1}: click, then move a knob${learning ? ' (learning; click to cancel)' : ''}`}
        onClick={() => getEngineClient().send({ type: 'midi.learn', slot: learning ? null : slot })}
      >
        {learning ? 'learning' : 'learn'}
      </PressButton>
      <Tooltip text={target ?? 'unbound'}>
        <span
          className="rr-readout rr-readout-muted rr-truncate rr-grow-line"
          data-testid={`midi-target-${slot}`}
        >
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

/**
 * SC03: the debug keymap's switch (a virtual MIDI device fed from the keyboard while the Game view
 * has focus; off by default, an editor preference: midi/keymap-prefs.ts).
 */
export function MidiKeymapToggle() {
  const prefs = useKeymapPrefs();
  return (
    <Toggle
      on={prefs.enabled}
      testId="midi-keymap-toggle"
      title={`Keyboard as a MIDI device while the editor's Game view has focus (not the output window). Keys: ${summarizeMidiKeymap(prefs.keymap ?? DEFAULT_MIDI_KEYMAP)}`}
      onClick={() => setKeymapPrefs(getKeymapPrefsStore(), { enabled: !prefs.enabled })}
    />
  );
}

/** SC03: the keymap as JSON (midi/keymap.ts format): edit or paste, Apply; Default = the shipped one. */
export function MidiKeymapEditor() {
  const prefs = useKeymapPrefs();
  const current = serializeMidiKeymap(prefs.keymap ?? DEFAULT_MIDI_KEYMAP);
  const [text, setText] = useState(current);
  const [prev, setPrev] = useState(current);
  const [error, setError] = useState<string | null>(null);
  if (current !== prev) {
    setPrev(current);
    setText(current);
    setError(null);
  }
  const apply = () => {
    const r = parseMidiKeymapText(text);
    if (!r.ok) return setError(r.error);
    setError(null);
    setKeymapPrefs(getKeymapPrefsStore(), { keymap: r.keymap });
  };
  return (
    <>
      <TextField
        aria-label="MIDI keymap JSON"
        data-testid="midi-keymap-text"
        invalid={error !== null}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') apply();
        }}
      />
      <Button data-testid="midi-keymap-apply" tip="Use this keymap" onClick={apply}>
        apply
      </Button>
      <Button
        data-testid="midi-keymap-default"
        tip="Back to the shipped keymap"
        onClick={() => setKeymapPrefs(getKeymapPrefsStore(), { keymap: null })}
      >
        default
      </Button>
      {error !== null && (
        <Tooltip text={error}>
          <span className="rr-readout rr-readout-muted rr-truncate" data-testid="midi-keymap-error">
            {error}
          </span>
        </Tooltip>
      )}
    </>
  );
}
