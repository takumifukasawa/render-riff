/**
 * Inspector MIDI section (U03; was midi/MidiPanel in the operator row): the device, one row per
 * slot (the CC bound to it, a level meter and Learn: click, then move a knob; VM1: the param it
 * drives, picked here and saved in the project, midi/targets-store.ts), and reset to the default
 * CC mapping. The MIDI input is on the output side (T411): this shows
 * its `midi.state` and sends `midi.learn` / `midi.resetMapping`.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { MidiTargetChange } from '../../../shared/project-midi';
import { getEngineClient, useEngineEvent } from '../host/engine-client';
import {
  DEFAULT_MIDI_KEYMAP,
  parseMidiKeymapText,
  serializeMidiKeymap,
  summarizeMidiKeymap,
} from '../midi/keymap';
import { getKeymapPrefsStore, setKeymapPrefs, useKeymapPrefs } from '../midi/keymap-prefs';
import { isFileParam } from '../midi/lane-targets';
import {
  isDeclaredTarget,
  midiDeafWord,
  midiCandidates,
  midiTargetDeaf,
  midiTargetMissing,
  midiTargetText,
  targetLeafId,
  targetOfLeaf,
  targetPicker,
} from '../midi/target-view';
import { DEFAULT_MIDI_TARGETS } from '../midi/targets';
import { getMidiTargetsStore, setMidiTarget } from '../midi/targets-store';
import { useFileTargets } from '../midi/use-file-targets';
import { useMidiTargets, useMidiTargetsView } from '../midi/use-midi-targets';
import { useEditorScene } from '../scene/use-editor-scene';
import { useDeclaredParams } from '../timeline/use-declared-params';
import { laneNames } from '../vfx-stack/lane-names';
import { Button, DropdownMenu, rectOf, TextField, Tooltip, TreePicker } from '../kit';
import type { Rect } from '../kit/position';
import { Note, PressButton, Toggle } from './controls';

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
      <MidiTargetControl slot={slot} />
      <MidiTargetNotes slot={slot} />
    </>
  );
}

/**
 * VM1: what the slot drives: the button opens a search + tree picker of the params it can be put
 * on (midi/target-view.ts `midiCandidates`); the menu puts the slot back on its default or on
 * nothing (pressed: the project has an assignment of its own, as an overridden VFX param's menu).
 * Saved in project.json, in effect at once; the param stays where it is until the knob moves.
 */
function MidiTargetControl({ slot }: { slot: number }) {
  const m = useMidiTargets();
  const scene = useEditorScene();
  const names = useMemo(() => laneNames(scene?.scene), [scene?.scene]);
  const btn = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<Rect | null>(null);
  const target = m.shown[slot] ?? null;
  // a param of an effect, a material or a post pass can lose its range: such a row asks, and again
  // when a material changes and on every effect edit; an open picker follows what comes and goes
  const watch = isDeclaredTarget(target);
  const files = useFileTargets();
  const declared = useDeclaredParams(watch || anchor !== null);
  const { refresh } = declared;
  useEffect(
    () => (watch ? getEngineClient().on('vfx.changed', refresh) : undefined),
    [watch, refresh],
  );
  const custom = m.custom[slot] ?? false;
  const missing = midiTargetMissing(m.targets[slot] ?? null, custom, scene, files);
  const list = declared.params?.list ?? null;
  const deaf = missing ? null : midiTargetDeaf(target, list);
  const nothing = missing ?? deaf;
  // what is wrong, in the row itself; how to repair it is the tooltip, as on the Show deck's faders
  const where = !missing
    ? midiDeafWord(target, list)
    : isFileParam(target ?? '')
      ? 'Not in use'
      : 'Not in scene';
  const text = midiTargetText(target, names);
  const change = (c: MidiTargetChange) => void setMidiTarget(getMidiTargetsStore(), slot, c);
  const picker = useMemo(
    () =>
      anchor
        ? targetPicker(
            midiCandidates(scene, declared.params?.list ?? null, m.lanesRunning),
            names,
            target,
            m.lanesRunning,
          )
        : null,
    [anchor, scene, declared.params, names, target, m.lanesRunning],
  );
  const open = () => {
    if (!btn.current) return;
    if (watch) refresh(); // (else opening asks)
    setAnchor(rectOf(btn.current));
  };
  const close = (refocus: boolean) => {
    setAnchor(null);
    if (refocus) btn.current?.focus({ preventScroll: true });
  };
  const usual = DEFAULT_MIDI_TARGETS[slot] ?? null;
  const problem = m.problems.find((p) => p.slot === slot);
  return (
    <span className="rr-row rr-grow-line">
      <Button
        ref={btn}
        truncate
        className="rr-midi-target"
        data-testid={`midi-target-${slot}`}
        data-target={target ?? ''}
        data-missing={nothing !== null || undefined}
        aria-haspopup="listbox"
        aria-expanded={anchor !== null}
        aria-label={`Slot ${slot + 1} drives ${text}${missing ? ' (not in this scene)' : deaf ? ` (${where.toLowerCase()}: MIDI cannot drive it)` : ''}`}
        tip={nothing ? `Drives nothing: ${nothing}` : (target ?? 'Drives nothing: pick a param')}
        onClick={() => (anchor ? close(false) : open())}
      >
        {nothing ? `${where}: ${text}` : text}
      </Button>
      <DropdownMenu
        variant="ghost"
        className="rr-midi-target-menu"
        data-testid={`midi-target-${slot}-menu`}
        aria-pressed={custom}
        aria-label={`Slot ${slot + 1} target: ${custom ? "this project's own" : 'default'}`}
        tip={custom ? "This project's own target (project.json)" : 'The default target'}
        menuLabel={`Slot ${slot + 1} target`}
        menuTestId={`midi-target-${slot}-menu-list`}
        items={[
          {
            id: 'default',
            label: `Default (${midiTargetText(usual, names)})`,
            enabled: custom || problem !== undefined,
          },
          { id: 'none', label: 'Unbind', enabled: m.targets[slot] != null },
        ]}
        onRun={(id) => change(id === 'default' ? 'default' : { id: null })}
      >
        ⋯
      </DropdownMenu>
      {anchor && picker && (
        <TreePicker
          nodes={picker.nodes}
          anchor={anchor}
          ignoreRef={btn}
          aria-label={`Param of slot ${slot + 1}`}
          searchLabel="Search params"
          preferredId={target === null ? null : targetLeafId(target)}
          initial={{ expanded: picker.expanded }}
          testId="midi-target-picker"
          onPick={(leaf) => {
            const id = targetOfLeaf(leaf);
            close(true);
            if (id !== null) change({ id });
          }}
          onClose={close}
        />
      )}
    </span>
  );
}

/** Why the slot's saved target is not used, or why the last change was not saved. */
function MidiTargetNotes({ slot }: { slot: number }) {
  const { problems, saveProblem } = useMidiTargetsView();
  const bad = problems.find((p) => p.slot === slot);
  return (
    <>
      {bad && (
        <Note testId={`midi-target-${slot}-problem`}>
          project.json: {bad.reason}; the default is used
        </Note>
      )}
      {saveProblem?.slot === slot && (
        <Note tone="error" testId={`midi-target-${slot}-save-problem`}>
          project.json was not saved: {saveProblem.reason}
        </Note>
      )}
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
