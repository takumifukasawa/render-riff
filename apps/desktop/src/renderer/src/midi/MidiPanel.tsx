/**
 * The MIDI panel: the MIDI module's UI (render-riff/midi, decision 0022: a plugin module), a tab
 * beside Settings. It used to be a section of the Settings panel; the rows, the remembered open
 * sections and the keywords search are the Inspector's (SectionPanel), the list of sections is
 * inspector-model.ts `midiSections`. Whether the panel is offered at all while the module is
 * disabled is decided by the shared panel -> module table (decision 0042), not here.
 */
import { useMemo } from 'react';
import { useEditorScene } from '../scene/use-editor-scene';
import { SectionPanel, type InspectorProps } from '../inspector/Inspector';
import { midiSections } from '../inspector/inspector-model';
import { useMidiTargetsView } from './use-midi-targets';

export function MidiPanel({ look }: Pick<InspectorProps, 'look'>) {
  const scene = useEditorScene();
  const { targets } = useMidiTargetsView();
  const sections = useMemo(() => midiSections(targets), [targets]);
  return (
    <SectionPanel
      sections={sections}
      ctx={{ look, scene }}
      slot="midi"
      searchLabel="Search the MIDI settings"
      searchTestId="midi-search"
      emptyText={(q) => `Nothing matches “${q.trim()}”`}
    />
  );
}
