/**
 * Screens (UI07): every editor panel / screen of the design reference page, drawn by the REAL
 * component fed with fixture data (fixtures.ts), at a fixed frame size so its baseline does not
 * depend on the window. A screen is `{ id, title, size, render }`: `render` gets the fixture ids
 * and returns the element, so UI08's layout checks render the same screens with injected text.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { DEFAULT_LOOK } from '../../../shared/project-look';
import { DesignedTitleBar } from '../chrome/TitleBar';
import { ConsolePanel } from '../console/ConsolePanel';
import { FrameDebuggerPanel } from '../frame-debugger/FrameDebuggerPanel';
import { Header } from '../header/Header';
import { SceneNoticeStrip } from '../header/SceneNoticeStrip';
import { HierarchyPanel } from '../hierarchy/HierarchyPanel';
import { Inspector } from '../inspector/Inspector';
import { settingsSections } from '../inspector/inspector-model';
import { getInspectorStore } from '../inspector/inspector-state';
import { Button, DialogContainer, FieldRow, KeyMarker, NumberField, Section } from '../kit';
import { FolderPicker } from '../projects/FolderPicker';
import { ProjectPanel } from '../project/ProjectPanel';
import { RecordBadge, RecordKeyNotice } from '../scene-view/RecordOverlay';
import { SceneViewToolbar } from '../scene-view/SceneViewPanel';
import { DEFAULT_GIZMO_SETTINGS } from '../scene-view/gizmo-settings';
import { askSceneIn, createSceneNotices, showSceneErrorIn } from '../scene/scene-notice';
import { createSelection, setSelection } from '../selection/selection';
import { SettingsPanel } from '../settings/SettingsPanel';
import { MidiPanel } from '../midi/MidiPanel';
import { ShowDeck } from '../show/ShowDeck';
import { TimelineView } from '../timeline/TimelinePanel';
import { VfxValuesFixture } from './vfx-fixture';
import { timelineFixture } from './timeline-fixture';
import { MaterialFixture } from './material-fixture';
import { FOLDER_START, hudFixture, installFixtures, type Fixtures } from './fixtures';

const noop = () => {};
const LOOK = {
  look: { ...DEFAULT_LOOK },
  onEdit: noop,
  onStartFrom: noop,
  saveProblem: null,
  mode: 'overlay' as const,
  onToggleLayout: noop,
};

/** An Inspector showing `id` (its own selection: the screens do not share the window's). */
function Details({ id }: { id: string | null }) {
  const selection = useMemo(() => {
    const s = createSelection();
    if (id) setSelection(s, [{ kind: 'entity', id }]);
    return s;
  }, [id]);
  return <Inspector look={LOOK} selection={selection} />;
}

/**
 * The Settings panel with every section folded, so one frame shows all section titles (the open
 * sections together are taller than a frame). Only Settings section ids are folded.
 */
function SettingsFolded() {
  useEffect(() => {
    const store = getInspectorStore();
    for (const sec of settingsSections()) store.setOpen(sec.id, false);
  }, []);
  return <SettingsPanel look={LOOK} />;
}

/**
 * Key markers (decision 0032): one animatable row per marker state, with the blocked flag on the
 * last two. The markers sit in one fixed slot at the row's right end, so the controls do not move.
 */
function KeyRows() {
  const rows = [
    ['Untracked', 'untracked', null],
    ['Animated', 'animated', null],
    ['Partial', 'partial', null],
    ['Keyed', 'keyed', null],
    ['Later director', 'animated', 'Held by a later director (Outro)'],
    ['Clock running', 'keyed', 'Pause to key'],
  ] as const;
  return (
    <Section title="Key markers" testId="keys-section">
      {rows.map(([label, state, blocked], i) => (
        <FieldRow key={label} label={label}>
          <NumberField
            label={label}
            value={i / 4}
            step={0.01}
            precision={2}
            testId={`keys-number-${i}`}
            onDragStart={noop}
            onDrag={noop}
            onDragEnd={noop}
            onDragCancel={noop}
            onSubmit={noop}
          />
          <KeyMarker
            state={state}
            blocked={blocked}
            label={label}
            tip={`${state === 'keyed' ? 'Remove key' : 'Add key'} at f12 in Main`}
          />
        </FieldRow>
      ))}
    </Section>
  );
}

/** Scene notices in a state of their own (an error / a question), not the page's. */
function Notices({ kind }: { kind: 'error' | 'ask' }) {
  const notices = useMemo(() => {
    const n = createSceneNotices();
    if (kind === 'error') showSceneErrorIn(n, 'Could not open scenes/missing.scene.json.');
    else void askSceneIn(n, 'Open another scene? Its edits could not be saved.', 'Open anyway');
    return n;
  }, [kind]);
  return <SceneNoticeStrip notices={notices} />;
}

const noPilot = {
  piloting: null,
  check: { ok: true as const, fov: 50 },
  canAlign: true,
  alignNote: null,
  stopReason: null,
  stopSeq: 0,
  lock: null,
};

export type Screen = {
  id: string;
  title: string;
  note: string;
  size: 'bar' | 'strip' | 'tight' | 'narrow' | 'panel' | 'tall' | 'wide' | 'dialog';
  render: (f: Fixtures) => ReactNode;
  /** The screen draws a dialog: it needs its frame as the dialog's container. */
  dialog?: boolean;
};

export const SCREENS: Screen[] = [
  {
    id: 'title-bar',
    title: 'Title bar (Windows / Linux)',
    note: 'Designed caption buttons and in-window menu (macOS keeps the OS traffic lights).',
    size: 'bar',
    render: () => <DesignedTitleBar kind="win" />,
  },
  {
    id: 'header-production',
    title: 'Header: Production layout',
    note: 'Layout switch, Play, status chips.',
    size: 'strip',
    render: () => <Header layout="production" projectName="Fixture project" />,
  },
  {
    id: 'header-failure',
    title: 'Header: failure chips',
    note: 'A disabled pass and "Last good not restored" (hud.tick), Production layout.',
    size: 'strip',
    render: () => (
      <Header layout="production" projectName="Fixture project" hud={hudFixture('bloom')} />
    ),
  },
  {
    id: 'header-show',
    title: 'Header: Show layout',
    note: 'Large targets, project name.',
    size: 'strip',
    render: () => <Header layout="show" projectName="Fixture project" />,
  },
  {
    id: 'header-tight',
    title: 'Header: 992 px wide',
    note: 'UI12: the chips shorten to their label (state colour, full text in the tooltip); the header stays one row.',
    size: 'tight',
    render: () => <Header layout="production" projectName="Fixture project" />,
  },
  {
    id: 'header-narrow',
    title: 'Header: 760 px wide',
    note: 'UI12: the chips that do not fit are in the More menu; the transport stays.',
    size: 'narrow',
    render: () => <Header layout="production" projectName="Fixture project" />,
  },
  {
    id: 'header-narrow-failure',
    title: 'Header: 760 px wide, failure chips',
    note: 'UI12: a fault stays visible, the rest is in More (the button takes the worst tone).',
    size: 'narrow',
    render: () => (
      <Header layout="production" projectName="Fixture project" hud={hudFixture('bloom')} />
    ),
  },
  {
    id: 'timeline',
    title: 'Timeline panel (TB7a)',
    note: 'Read-only: track list with a red unresolved binding, ruler, clip lanes, ease ramps, keys drawn by interpolation (cubic circle, linear diamond, ease hourglass, constant square; halves where in and out differ), event markers as flags with their names (clipped at the next marker; one after the end, dimmed), paused playhead.',
    size: 'wide',
    render: () => <TimelineView {...timelineFixture()} />,
  },
  {
    id: 'timeline-record',
    title: 'Timeline panel: Record on (TBR4)',
    note: 'Record button pressed (red), red ruler tint and playhead halo; the note names why Record is suspended or went off.',
    size: 'wide',
    render: () => (
      <TimelineView
        {...timelineFixture()}
        nav={{
          head: <Button tip="New timeline">New</Button>,
          note: null,
          record: { on: true, active: true, unavailable: null, onToggle: noop },
        }}
      />
    ),
  },
  {
    id: 'scene-record',
    title: 'Scene view: Record badge and key notice (TBR4)',
    note: 'REC <timeline> f<frame> (top right; in Play a second line: only keys stay after Stop) and, after a key, "Keyed <Field> at f<frame>" with Undo (bottom right).',
    size: 'panel',
    render: () => (
      <div className="rr-viewport rr-viewport-scene">
        <RecordBadge file="intro" frame={24} suspended={null} play />
        <RecordKeyNotice
          notice={{ id: 1, text: 'Keyed Cube transform.t at f24', file: 'intro', origin: 'record' }}
          onUndo={noop}
        />
      </div>
    ),
  },
  {
    id: 'notice-error',
    title: 'Notice strip: error',
    note: 'A failed scene open: message and Dismiss.',
    size: 'bar',
    render: () => <Notices kind="error" />,
  },
  {
    id: 'notice-ask',
    title: 'Notice strip: question',
    note: 'The confirm strip with its two actions.',
    size: 'bar',
    render: () => <Notices kind="ask" />,
  },
  {
    id: 'scene-toolbar',
    title: 'Scene view toolbar',
    note: 'Tool, axes, snap, gizmos, view mode, pilot, show flags.',
    size: 'bar',
    render: () => (
      <SceneViewToolbar
        tool={DEFAULT_GIZMO_SETTINGS.tool}
        pilot={noPilot}
        space={DEFAULT_GIZMO_SETTINGS.space}
        snap={DEFAULT_GIZMO_SETTINGS.snap}
        gizmos={DEFAULT_GIZMO_SETTINGS.gizmos}
        viewMode={DEFAULT_GIZMO_SETTINGS.viewMode}
        flags={DEFAULT_GIZMO_SETTINGS.flags}
      />
    ),
  },
  {
    id: 'hierarchy',
    title: 'Hierarchy',
    note: 'The scene tree with icons, nesting and the Add menu.',
    size: 'panel',
    render: () => <HierarchyPanel />,
  },
  {
    id: 'details-camera',
    title: 'Details: Camera',
    note: 'Actor with the camera sections.',
    size: 'panel',
    render: (f) => <Details id={f.ids.camera} />,
  },
  {
    id: 'details-light',
    title: 'Details: Directional Light',
    note: 'Light sections (colour, intensity, shadows).',
    size: 'panel',
    render: (f) => <Details id={f.ids.sun} />,
  },
  {
    id: 'details-mesh',
    title: 'Details: Cube',
    note: 'Mesh actor with the Transform section.',
    size: 'panel',
    render: (f) => <Details id={f.ids.cube} />,
  },
  {
    id: 'details-sdf',
    title: 'Details: SDF Object',
    note: 'SDF actor.',
    size: 'panel',
    render: (f) => <Details id={f.ids.sdf} />,
  },
  {
    id: 'details-particles',
    title: 'Details: Particles',
    note: 'Particle lane actor.',
    size: 'panel',
    render: (f) => <Details id={f.ids.particles} />,
  },
  {
    id: 'vfx-values',
    title: 'VFX: a refused edit and the value table',
    note: 'The stack folded, the strip after a refused removal, the table with alive, dead and empty rows, a NaN and a Value without a value.',
    size: 'panel',
    render: () => <VfxValuesFixture />,
  },
  {
    id: 'details-post',
    title: 'Details: Post Process Volume',
    note: 'Post / Grade / full pass rows with sliders and the LUT field.',
    size: 'panel',
    render: (f) => <Details id={f.ids.post} />,
  },
  {
    id: 'details-keys',
    title: 'Details: key markers',
    note: 'Key marker states in a row (untracked, animated, partial, keyed) and blocked.',
    size: 'panel',
    render: () => <KeyRows />,
  },
  {
    id: 'details-empty',
    title: 'Details: nothing selected',
    note: 'The empty Inspector: one guide line pointing at the Settings panel.',
    size: 'panel',
    render: () => <Details id={null} />,
  },
  {
    id: 'settings',
    title: 'Settings',
    note: 'Every settings section, folded: Post Process, Output, Render, Modules, Editor look, Lighting, Shadow, SDF.',
    size: 'tall',
    render: () => <SettingsFolded />,
  },
  {
    id: 'midi',
    title: 'MIDI',
    note: "The MIDI module's panel (a tab beside Settings): device, 16 slots with Learn, reset, bindable params, keyboard device, keymap.",
    size: 'tall',
    render: () => <MidiPanel look={LOOK} />,
  },
  {
    id: 'project',
    title: 'Project',
    note: 'Folder tree, toolbar, search, type filter, tiles.',
    size: 'wide',
    render: () => (
      <ProjectPanel functions={[]} activeId="" dirtyIds={[]} errorIds={[]} onSelect={noop} />
    ),
  },
  {
    id: 'console',
    title: 'Console',
    note: 'Info, warning and error lines with source and time.',
    size: 'wide',
    render: () => <ConsolePanel />,
  },
  {
    id: 'frame-debugger',
    title: 'Frame Debugger',
    note: 'A captured frame: pass list, reads / writes, counters.',
    size: 'wide',
    render: () => <FrameDebuggerPanel />,
  },
  {
    id: 'show-deck',
    title: 'Show deck',
    note: 'MIDI faders and the output state.',
    size: 'wide',
    render: () => <ShowDeck active />,
  },
  {
    id: 'folder-picker',
    title: 'Folder picker',
    note: 'The in-app browser for Open / New Project (a modal Dialog, drawn inside its frame).',
    size: 'dialog',
    dialog: true,
    render: () => (
      <FolderPicker
        kind="open"
        start={FOLDER_START}
        places={[
          { name: 'Home', path: '/work' },
          { name: 'Projects', path: FOLDER_START },
        ]}
        confirm={async (path) => ({ ok: true, path })}
        onDone={noop}
      />
    ),
  },
  // last: a screen added in between would move the frames below it (and their pictures)
  {
    id: 'details-material',
    title: 'Details: Material file',
    note: 'A selected material: file, shader, users, built-in values and the params of its shader.',
    size: 'panel',
    render: () => <MaterialFixture />,
  },
];

function Frame({ screen, fixtures }: { screen: Screen; fixtures: Fixtures }) {
  const [el, setEl] = useState<HTMLElement | null>(null);
  return (
    <section
      className="rr-gallery-screen"
      aria-label={screen.title}
      data-testid={`screen-${screen.id}`}
    >
      <h2>{screen.title}</h2>
      <p>{screen.note}</p>
      <div
        ref={setEl}
        className="rr-gallery-frame"
        data-size={screen.size}
        data-testid={`screen-${screen.id}-frame`}
      >
        {(!screen.dialog || el) && (
          <DialogContainer.Provider value={el}>{screen.render(fixtures)}</DialogContainer.Provider>
        )}
      </div>
    </section>
  );
}

export function Screens() {
  const [fixtures, setFixtures] = useState<Fixtures | null>(null);
  useEffect(() => {
    let live = true;
    void installFixtures().then((f) => live && setFixtures(f));
    return () => {
      live = false;
    };
  }, []);
  if (!fixtures) return <p className="rr-note">Loading fixtures…</p>;
  return (
    <div className="rr-gallery-screens" data-testid="screens" data-ready="true">
      {SCREENS.map((s) => (
        <Frame key={s.id} screen={s} fixtures={fixtures} />
      ))}
    </div>
  );
}
