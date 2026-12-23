/**
 * The Settings panel (inspector-scene-settings S2): the app and project settings that used to be
 * the Inspector's global sections (Output, Render, Modules, Editor look, ...; MIDI has its own panel, midi/MidiPanel.tsx). The rows,
 * the remembered open sections and the keywords search are the Inspector's (SectionPanel); only
 * the list of sections (inspector-model.ts `settingsSections`) differs.
 */
import { useMemo } from 'react';
import { useEditorScene } from '../scene/use-editor-scene';
import { SectionPanel, type InspectorProps } from '../inspector/Inspector';
import { useMidiTargetsView } from '../midi/use-midi-targets';
import { settingsSections } from '../inspector/inspector-model';

export function SettingsPanel({ look }: Pick<InspectorProps, 'look'>) {
  const scene = useEditorScene();
  const { targets } = useMidiTargetsView();
  const sections = useMemo(() => settingsSections(targets), [targets]);
  return (
    <SectionPanel
      sections={sections}
      ctx={{ look, scene }}
      slot="settings"
      searchLabel="Search the settings"
      searchTestId="settings-search"
      emptyText={(q) => `Nothing matches “${q.trim()}”`}
    />
  );
}
