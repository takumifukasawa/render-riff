/**
 * Screen blocks of the layout stability check (UI08): the REAL panels of the Screens section, fed
 * with injected text through the fixture stores (names in the scene, the project tree, the console,
 * the capture, the MIDI state, the folder picker). `items` are the elements whose boxes must not
 * move; an element the text is shown IN is a slot with a fixed or bounded width, so it is an item
 * too, unless it is listed in `grows` (the last element of its line, sized by its text).
 *
 * Not checked on purpose: lines of the Console log wrap (reading the whole message is the log's
 * job; only the lines BEFORE the changed one and the toolbar are items), and the Details / Project
 * scroll areas may get longer (their siblings stay).
 */
import { useMemo } from 'react';
import { DEFAULT_LOOK } from '../../../shared/project-look';
import { DesignedTitleBar } from '../chrome/TitleBar';
import { ConsolePanel } from '../console/ConsolePanel';
import { appendConsoleLog, clearConsoleLog, getConsoleLog } from '../console/console-log';
import { FrameDebuggerPanel } from '../frame-debugger/FrameDebuggerPanel';
import { Header } from '../header/Header';
import { SceneNoticeStrip } from '../header/SceneNoticeStrip';
import { HierarchyPanel } from '../hierarchy/HierarchyPanel';
import { Inspector } from '../inspector/Inspector';
import { FolderPicker } from '../projects/FolderPicker';
import { ProjectPanel } from '../project/ProjectPanel';
import { SceneViewToolbar } from '../scene-view/SceneViewPanel';
import { DEFAULT_GIZMO_SETTINGS } from '../scene-view/gizmo-settings';
import {
  askSceneIn,
  dismissSceneNotice,
  getSceneNotices,
  showSceneError,
  createSceneNotices,
  showSceneErrorIn,
} from '../scene/scene-notice';
import { getEditorScene } from '../scene/scene-boot';
import { renameEntity } from '../scene/scene-edits';
import { createSelection, getAppSelection, setSelection } from '../selection/selection';
import { ShowDeck } from '../show/ShowDeck';
import {
  emitMidi,
  FOLDER_START,
  getFixtureIds,
  hudFixture,
  recapture,
  setFolderText,
  setPassText,
  setTreeText,
} from './fixtures';
import {
  KIT_TEXTS,
  TEXT_JAPANESE,
  TEXT_LONG,
  TEXT_SHORT,
  TEXT_UNBROKEN,
  type StableBlock,
  type StableState,
} from './stable-layout';

const noop = () => {};
/** Texts for data that cannot be empty (a name is never ''). */
const NAMES = [TEXT_SHORT, TEXT_LONG, TEXT_UNBROKEN, TEXT_JAPANESE] as const;
/** Hover / focus on the controls of a screen. */
const POINTER: readonly StableState[] = ['hover', 'focus-visible'];
const BUTTONS = '.rr-btn, button.rr-chip, .rr-select, .rr-caption, .rr-tab, .rr-section-head';

/** Gives the fixture actors the text as name (a name that is empty or unchanged is ignored by the store). */
function renameActors(text: string): void {
  const rt = getEditorScene();
  if (!rt) return;
  const ids = getFixtureIds();
  for (const id of [ids.cube, ids.sdf, ids.point, ids.spot, ids.group, ids.child, ids.camera])
    renameEntity(rt.store, id, text);
  setSelection(getAppSelection(), []);
}

function Details({ id }: { id: string | null }) {
  const selection = useMemo(() => {
    const s = createSelection();
    if (id) setSelection(s, [{ kind: 'entity', id }]);
    return s;
  }, [id]);
  return (
    <Inspector
      selection={selection}
      look={{
        look: { ...DEFAULT_LOOK },
        onEdit: noop,
        onStartFrom: noop,
        saveProblem: null,
        mode: 'overlay',
        onToggleLayout: noop,
      }}
    />
  );
}

const detail = (
  id: string,
  title: string,
  pick: (ids: ReturnType<typeof getFixtureIds>) => string | null,
): StableBlock => ({
  id: `screen-${id}`,
  title,
  frame: 'panel',
  texts: NAMES,
  states: POINTER,
  items: '.rr-section, .rr-section-head, .rr-field, .rr-field-label, .rr-field-control, .rr-text',
  force: BUTTONS,
  apply: (text) => renameActors(text),
  // the inspector reads the entity at the time of the render: remount on a new name
  render: (c) => <Details key={c.text} id={pick(getFixtureIds())} />,
});

const noPilot = {
  piloting: null,
  check: { ok: true as const, fov: 50 },
  canAlign: true,
  alignNote: null,
  stopReason: null,
  stopSeq: 0,
  lock: null,
};

function Notices({ kind, text }: { kind: 'error' | 'ask'; text: string }) {
  const notices = useMemo(() => {
    const n = createSceneNotices();
    if (kind === 'error') showSceneErrorIn(n, text);
    else void askSceneIn(n, text, 'Open anyway');
    return n;
  }, [kind, text]);
  return <SceneNoticeStrip notices={notices} />;
}

function setConsole(text: string): void {
  const log = getConsoleLog();
  clearConsoleLog(log);
  const t0 = Date.UTC(2026, 0, 2, 3, 4, 5);
  const lines = [
    { level: 'info', source: 'engine', message: 'Engine ready: 960x540, 60 fps' },
    { level: 'warn', source: 'file', message: 'scene main: unknown field "legacy" ignored' },
    { level: 'error', source: 'compiler', message: text },
  ] as const;
  lines.forEach((l, i) => appendConsoleLog(log, l as never, t0 + i * 1000));
}

/**
 * UD1 (decision 0013 addendum 2026-12-25): the project name takes the width of its text (up to a
 * cap), so opening another project moves the scene name and the chips after it. Everything else in
 * the header stays: the layout tabs, the transport and the panics.
 */
const PROJECT_NAME_ITEMS = '.rr-header, .rr-header-layouts, .rr-header-end, .rr-header-end > *';

export const SCREEN_BLOCKS: StableBlock[] = [
  {
    // the scene notice under the header must not push the editor below it (it is drawn over it)
    id: 'screen-shell-notice',
    title: 'Header + notice strip over the editor',
    frame: 'strip',
    texts: [TEXT_SHORT, TEXT_LONG],
    states: ['error'],
    items: '.rr-header, [data-stable="content"]',
    apply: (text, state) => {
      const n = getSceneNotices();
      dismissSceneNotice(n);
      if (state === 'error') showSceneError(text);
    },
    render: () => (
      <>
        <Header layout="production" projectName="Fixture project" />
        <div data-stable="content" style={{ height: '2rem' }} />
      </>
    ),
  },
  {
    id: 'screen-title-bar',
    title: 'Title bar',
    frame: 'bar',
    texts: [''],
    states: POINTER,
    items: '.rr-titlebar > *, .rr-titlebar-menus > *, .rr-captions > *',
    force: BUTTONS,
    render: () => <DesignedTitleBar kind="win" />,
  },
  ...(['production', 'show'] as const).map((layout): StableBlock => ({
    id: `screen-header-${layout}`,
    title: `Header: ${layout}`,
    frame: 'strip',
    texts: [TEXT_SHORT, ...NAMES.slice(1)],
    states: POINTER,
    items: PROJECT_NAME_ITEMS,
    force: BUTTONS,
    render: (c) => <Header layout={layout} projectName={c.text} />,
  })),
  {
    // UI10: the hud.tick failure chips (a disabled pass named by the text; '' = only "Last good
    // not restored") next to the other chips and the layout switch
    id: 'screen-header-failure',
    title: 'Header: failure chips',
    frame: 'strip',
    texts: ['bloom', '', TEXT_LONG, TEXT_UNBROKEN, TEXT_JAPANESE],
    states: POINTER,
    items: '.rr-header > *, .rr-header-end > *, .rr-header [role="status"] > *',
    force: BUTTONS,
    render: (c) => (
      <Header layout="production" projectName="Fixture project" hud={hudFixture(c.text)} />
    ),
  },
  ...(['tight', 'narrow'] as const).map((frame): StableBlock => ({
    // UI12: the same text changes in a header that has to shorten its chips / move them into More
    id: `screen-header-${frame}`,
    title: `Header: ${frame} frame`,
    frame,
    texts: [TEXT_SHORT, ...NAMES.slice(1)],
    states: POINTER,
    items: PROJECT_NAME_ITEMS,
    force: BUTTONS,
    render: (c) => <Header layout="production" projectName={c.text} />,
  })),
  {
    id: 'screen-header-narrow-failure',
    title: 'Header: narrow frame, failure chips',
    frame: 'narrow',
    texts: ['bloom', '', TEXT_LONG, TEXT_UNBROKEN, TEXT_JAPANESE],
    states: POINTER,
    items: '.rr-header > *, .rr-header-end > *, .rr-header [role="status"] > *',
    force: BUTTONS,
    render: (c) => (
      <Header layout="production" projectName="Fixture project" hud={hudFixture(c.text)} />
    ),
  },
  ...(['error', 'ask'] as const).map((kind): StableBlock => ({
    id: `screen-notice-${kind}`,
    title: `Notice strip: ${kind}`,
    frame: 'bar',
    texts: KIT_TEXTS,
    states: POINTER,
    items: '.rr-notice, .rr-notice-text, .rr-notice .rr-btn',
    force: BUTTONS,
    render: (c) => <Notices key={`${kind}-${c.text}`} kind={kind} text={c.text} />,
  })),
  {
    id: 'screen-scene-toolbar',
    title: 'Scene view toolbar',
    frame: 'bar',
    texts: [''],
    states: POINTER,
    items: '.rr-scene-toolbar > *, .rr-scene-toolbar .rr-btn, .rr-scene-toolbar .rr-select-wrap',
    force: BUTTONS,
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
    id: 'screen-hierarchy',
    title: 'Hierarchy',
    frame: 'panel',
    texts: NAMES,
    states: ['hover', 'focus-visible', 'selected'],
    items: '[role="treeitem"], .rr-tree-row > *, [data-testid="hierarchy-add"]',
    grows: '[data-testid^="hierarchy-name-"]',
    force: '[data-testid="hierarchy-add"]',
    apply: (text, state) => {
      renameActors(text);
      if (state === 'selected')
        setSelection(getAppSelection(), [{ kind: 'entity', id: getFixtureIds().cube }]);
    },
    render: () => <HierarchyPanel />,
  },
  detail('details-mesh', 'Details: Cube', (i) => i.cube),
  detail('details-sdf', 'Details: SDF Object', (i) => i.sdf),
  detail('details-camera', 'Details: Camera', (i) => i.camera),
  detail('details-light', 'Details: Directional Light', (i) => i.sun),
  detail('details-post', 'Details: Post Process Volume', (i) => i.post),
  detail('details-particles', 'Details: Particles', (i) => i.particles),
  detail('details-empty', 'Details: nothing selected', () => null),
  {
    id: 'screen-project',
    title: 'Project',
    frame: 'wide',
    texts: NAMES,
    states: POINTER,
    items:
      '.rr-btn, .rr-text, .rr-select-wrap, .rr-segmented, .rr-crumb, .rr-folder-li, .rr-tile, nav, section',
    grows: '.rr-crumb',
    force: BUTTONS,
    apply: (text) => setTreeText(text),
    render: (c) => (
      <ProjectPanel
        key={c.text}
        functions={[]}
        activeId=""
        dirtyIds={[]}
        errorIds={[]}
        onSelect={noop}
      />
    ),
  },
  {
    id: 'screen-console',
    title: 'Console',
    frame: 'wide',
    texts: NAMES,
    states: POINTER,
    // wrapped log lines are the log's job: the lines BEFORE the changed one, the slots of the changed
    // line (time / source / level) and the toolbar must stay put
    items:
      '[data-testid="console-count"], [data-testid="console-clear"], [role="log"], [data-testid="console-line"]:not(:last-child), [data-testid="console-line"]:last-child > span:not(:last-child)',
    force: BUTTONS,
    apply: (text) => setConsole(text),
    render: () => <ConsolePanel />,
  },
  {
    id: 'screen-frame-debugger',
    title: 'Frame Debugger',
    frame: 'wide',
    texts: NAMES,
    states: POINTER,
    items:
      '.rr-btn, .rr-select-wrap, [data-testid="frame-debugger-status"], [data-testid="frame-debugger-passes"], [data-testid="frame-debugger-pass"], .rr-fd-grid > *, [data-testid="frame-debugger-readout"], [data-testid="frame-debugger-details"] > h3',
    force: BUTTONS,
    apply: async (text) => {
      setPassText(text);
      await recapture();
    },
    render: () => <FrameDebuggerPanel />,
  },
  {
    id: 'screen-show-deck',
    title: 'Show deck',
    frame: 'wide',
    texts: NAMES,
    states: POINTER,
    items:
      '.rr-btn, .rr-fader, .rr-fader > span, [data-testid="deck-output-state"], [data-testid="deck-faders"] > *, [data-testid="deck-output"], [data-testid="deck-reserved"]',
    force: '.rr-btn, .rr-fader',
    apply: (text) => emitMidi(text),
    render: () => <ShowDeck active />,
  },
  {
    id: 'screen-folder-picker',
    title: 'Folder picker',
    frame: 'dialog',
    dialog: true,
    texts: NAMES,
    states: POINTER,
    grows: '.rr-fp-places .rr-btn:last-child',
    items:
      '.rr-dialog-title, .rr-fp-row, .rr-fp-row > *, .rr-fp-entry, .rr-fp-count, .rr-dialog-footer .rr-btn',
    force: BUTTONS,
    apply: (text) => setFolderText(text),
    render: (c) => (
      <FolderPicker
        key={c.text}
        kind="open"
        start={FOLDER_START}
        places={[
          { name: 'Home', path: '/work' },
          { name: c.text, path: FOLDER_START },
        ]}
        confirm={async (path) => ({ ok: true, path })}
        onDone={noop}
      />
    ),
  },
];
