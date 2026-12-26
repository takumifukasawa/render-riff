/**
 * Project panel (U05, PJ03, PB01; Production layout's left dock): the project folder as a Content
 * Browser (UE5; decision 0016 Q120-Q121). Left: the folder tree (folders only, plus the
 * "Recordings (app data)" virtual folder; hidden by default when the panel is narrow, the
 * "Folders" button shows it). Right: the selected folder's items as tiles or a list (name / type /
 * modified), or, with a search text, the matching items of the whole project (each with its
 * folder). Top: the breadcrumb (each part opens that folder), the search, the type filter, the
 * view toggle, Refresh. The folder collapse state, the view and the hidden tree are kept in this
 * browser's storage (per-viewer conveniences).
 *
 * Items: a type icon and a thin type-colour strip (project/asset-types.tsx). PB04 (UE5 Content
 * Browser, 0016 Q122): a click selects an item; a double-click (or Enter) activates it
 * (`activate`, `itemAction`): a folder opens; a shader / SDF map with an editable function shows
 * it in the code editor (unsaved and compile-error marks from the function sessions); another
 * scene of `scenes/` opens (PB03 `openScene`; the open one is marked); an app recording becomes
 * the capture playback clip (plays it, looped, like the Source panel's double-click); a `.cube`
 * LUT one level under the root becomes the LUT file of the selected Post Process Volume, else of
 * the only one (one undo step), else the reason is shown; `project.json` shows the project's name;
 * the rest is greyed and its tooltip says why (RV01). PB04 (Q123): files drag (HTML5, custom MIME
 * type, project-dnd.ts) onto the Scene view / the Hierarchy (placed in the scene) and onto the
 * matching Details fields (SDF map, LUT file). Arrow keys move the selection inside the contents.
 * The listing comes from main (read-only, bounded); it is read again on
 * demand, when a sketch file changes on disk, or the function / scene set changes: no polling.
 * The set list has a disabled placeholder.
 *
 * PB02 (0016 Q124): a context menu on an item, a tree folder or the empty contents area
 * (right-click, or the context-menu key / Shift+F10 on the focused item / folder;
 * ProjectFileMenu.tsx, entries in file-ops-model.ts): New Folder / New Shader (created by main
 * under a free default name, then selected and put into rename), Rename (inline in the contents;
 * F2 on the selected item or a tree folder; PB06: the references to it are rewritten, in the saved
 * scenes (main) and the open scene (one undo step), and the Code tabs follow the new file name;
 * it asks only where that is not certain, see `renameWarning`), Delete (to the OS trash; asks for a folder, several items or
 * a referenced file), Reveal in Finder / Explorer, Copy Path (project-relative; Alt or the second
 * entry = absolute). Refusals (bad names, an existing item, the open scene, project.json) show
 * their reason in the panel. After an operation the listing is read again and the new / renamed
 * item is selected and focused.
 *
 * PF03 (review fixes): activating a shader also brings the Code tab forward (F2); an inert item
 * carries its reason as its accessible description and Enter on it shows the reason (F6); the
 * menu offers "Place in Scene" for SDF maps / LUTs (the Hierarchy-root drop, F7) and "New Scene"
 * in scenes/ (a name strip, then the `scene.new` command, F8); greyed items use the
 * --vj-panel-fg-inert token (>= 4.5:1, no opacity, F9); listings are applied newest-first only
 * (latest-only.ts, C8); a repeated LUT / recording activation does nothing (project-activate.ts).
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import type {
  DragEvent as ReactDragEvent,
  KeyboardEvent,
  MouseEvent as ReactMouseEvent,
} from 'react';
import { PANEL_IDS } from '../../../shared/panels';
import { isWithin, joinPath, parentPath } from '../../../shared/project-files';
import { idleDocEdit } from '../doc-edit/store';
import { createMaterialFile, freeMaterialName } from '../material-editor/new-material';
import { pageMaterialEdit } from '../material-editor/page';
import { materialPath } from '../../../shared/project-material-refs';
import { functionRenameProblem, type RenamedItem } from '../../../shared/project-rename-refs';
import type { ProjectTreeListing } from '../../../shared/project-tree';
import { getSourceStore, refreshRecordingsSourceStore, useSource } from '../capture/source-store';
import { getEngineClient } from '../host/engine-client';
import { appendConsoleLog, getConsoleLog } from '../console/console-log';
import { getTimelineDocs } from '../timeline/docs-boot';
import {
  fixedFunctionFiles,
  followRenamedFunctions,
  getFunctionRegistry,
  getFunctionSessions,
  renameDraftProblem,
} from '../editor/functions/app-functions';
import { fileGoneFunctionSessions } from '../editor/functions/sessions';
import { execCommand } from '../commands/registry';
import { currentPlatform, getWindowCommands } from '../commands/window-commands';
import {
  Button,
  isContextMenuKey,
  ListBox,
  ListRow,
  Select,
  setDragPreview,
  TextField,
  Tooltip,
} from '../kit';
import type { EditableFunction } from '../editor/functions/registry';
import { useEngineEvent } from '../host/engine-client';
import { POST_LUT_PATH_ID, postFieldPath, primaryDataPath } from '@render-riff/scene';
import { selectedEntityIds } from '../hierarchy/hierarchy-state';
import { appSceneRegistry } from '../scene/app-registry';
import { SCENE_COMMANDS, openScene } from '../scene/scene-commands';
import { newSceneNameProblem } from '../scene/scene-open';
import { moveRenamedFunctions } from './rename-functions';
import { moveRenamedDoc } from './rename-docs';
import { renameTimelines, timelineRefs } from './rename-timelines';
import { renameFileRefs, renameFileRefsProblem, setEntityValue } from '../scene/scene-edits';
import { flushEditorScene } from '../scene/scene-boot';
import {
  dropDeletedMaterial,
  followRenamedMaterial,
  materialIdOfPath,
  selectMaterial,
} from '../selection/material-selection';
import {
  dropDeletedPostFile,
  followRenamedPostFile,
  selectPostFile,
} from '../selection/post-file-selection';
import { getAppSelection, getSelection } from '../selection/selection';
import { useEditorScene, type EditorSceneView } from '../scene/use-editor-scene';
import { ASSET_TYPES, AssetIcon, FOLDER_COLOR, assetTypeInfo } from './asset-types';
import {
  deleteQuestion,
  editablePath,
  fileMenuEntries,
  fileTarget,
  functionFileRefs,
  goneFunctionFiles,
  mergeFileRefs,
  nameStemLength,
  newItemFolder,
  renameOutcome,
  renameProblem,
  renameWarning,
  sceneFileRefs,
  type FileMenuAction,
  type MenuTarget,
} from './file-ops-model';
import { ProjectFileMenu } from './ProjectFileMenu';
import { createLatestGate, latestOnly } from './latest-only';
import { activateProjectItem, createActivateGuard } from './project-activate';
import {
  dropOsFiles,
  endProjectDrag,
  leaveProjectDrop,
  overOsFiles,
  placeProjectItem,
  startProjectDrag,
} from './project-dnd';
import { importMessages, dragPayloadOf, lutApplyPlan } from './project-drop';
import {
  RECORDINGS_FOLDER,
  RECORDINGS_FOLDER_NAME,
  SCENE_SUFFIX,
  breadcrumb,
  folderRows,
  formatModified,
  moveSelection,
  resolveFolder,
  visibleItems,
  type MoveKey,
  type ProjectItem,
  type TypeFilter,
} from './project-model';

export type ProjectPanelProps = {
  functions: readonly Pick<EditableFunction, 'id' | 'label' | 'sketch' | 'file'>[];
  activeId: string;
  dirtyIds: readonly string[];
  errorIds: readonly string[];
  onSelect: (id: string) => void;
};

/**
 * PB04 (Q122): a double-clicked LUT is the LUT file of the selected Post Process Volume, else of
 * the only one (one undo step); null = done, 'same' = that volume already uses it (PF03 C6: a
 * repeat adds no second undo step), else why not.
 */
function applyLut(view: EditorSceneView | null, path: string): null | 'same' | { reason: string } {
  if (!view) return { reason: 'the scene is still loading' };
  const selected = selectedEntityIds(getSelection(getAppSelection()));
  const t = lutApplyPlan(view.scene, selected, appSceneRegistry, path);
  if (!t.ok) return { reason: t.reason };
  if (t.same) return 'same';
  const e = view.scene.entities.find((x) => x.id === t.id);
  if (!e) return { reason: 'the scene refused the LUT file (see Console)' };
  const at = primaryDataPath(e, ...postFieldPath(POST_LUT_PATH_ID));
  return setEntityValue(view.store, t.id, at, path, 'Set LUT file')
    ? null
    : { reason: 'the scene refused the LUT file (see Console)' };
}

/** PF03 F8: a free default name for New Scene (`new-scene`, `new-scene-2`, ...). */
function freeSceneName(existing: readonly string[]): string {
  const taken = new Set(existing.map((n) => n.toLowerCase()));
  for (let i = 1; ; i++) {
    const n = i === 1 ? 'new-scene' : `new-scene-${i}`;
    if (!taken.has(n)) return n;
  }
}

const COLLAPSED_KEY = 'render-riff.project-panel.collapsed';
const VIEW_KEY = 'render-riff.project-panel.view';
const TREE_HIDDEN_KEY = 'render-riff.project-panel.tree-hidden';
/** Below this panel width the folder tree is hidden unless asked for, and the list is one column. */
const NARROW_PX = 420;

function readStored(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? null : (JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

function store(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage blocked: the default comes back next time
  }
}

function loadCollapsed(): Set<string> {
  const raw = readStored(COLLAPSED_KEY);
  return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []);
}

type ViewMode = 'tiles' | 'list';
const loadView = (): ViewMode => (readStored(VIEW_KEY) === 'list' ? 'list' : 'tiles');

const MOVE_KEYS: readonly string[] = [
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
];

const MUTED = 'text-vj-panel-fg-muted';
/** PF03 F9: greyed (inert) item text: its own token, >= 4.5:1 on the panel (no opacity on top). */

/** PB02: the open context menu (where it was opened, so a keyboard close returns there). */
type OpenMenu = { target: MenuTarget; x: number; y: number; returnTo: HTMLElement | null };
/** PB02: the inline rename (the typed name and, after a refused submit, why). */
type Editing = { path: string; value: string; problem: string | null };
/** PB02: the one question asked before a Rename of a referenced file / a Delete. */
type Confirm = { message: string; ok: string; run: () => Promise<void>; cancel: () => void };
/** PF03 F8: the New Scene name strip (the typed name and, after a refused submit, why). */
type NewScene = { value: string; problem: string | null; returnTo: HTMLElement | null };

const baseOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const isWindowsPlatform = () =>
  typeof navigator !== 'undefined' && /^win/i.test(navigator.platform ?? '');
const pathMenuFor = (t: MenuTarget) => (t.kind === 'item' ? t.item.path : t.folder);

const folderLabel = (folder: string, projectName: string | null) =>
  folder === RECORDINGS_FOLDER
    ? RECORDINGS_FOLDER_NAME
    : folder === ''
      ? (projectName ?? 'Project')
      : folder;

const typeLabel = (item: ProjectItem) =>
  item.kind === 'dir'
    ? 'Folder'
    : item.kind === 'project'
      ? 'Project file'
      : assetTypeInfo(item.assetType ?? 'other').label;

function itemTitle(item: ProjectItem): string {
  // PB04 (UE5): a click selects, a double-click (or Enter) acts, a drag places it
  if (item.lutPath !== undefined)
    return `${item.lutPath}: double-click to use it as the selected (or the only) Post Process Volume's LUT; drag it into the scene, the Hierarchy or a LUT field`;
  if (item.scenePath !== undefined && !item.open)
    return `${item.scenePath}: double-click to open this scene`;
  if (item.recordingFile !== undefined)
    return `${item.name}: double-click to make it the capture playback clip (plays it)`;
  if (item.materialId !== undefined)
    return `${item.path}: click to edit its values in the Inspector`;
  if (item.postId !== undefined) return `${item.path}: click to see its state in the Inspector`;
  if (item.kind === 'sdf')
    return `${item.path}${item.reason ? `: ${item.reason}` : ''}; drag it into the scene, the Hierarchy or an SDF map field`;
  const where = item.folder === RECORDINGS_FOLDER ? item.name : item.path;
  // RV01 (review try-out F6): an item that does nothing says why
  return item.reason ? `${where}: ${item.reason}` : where;
}

function Marks({ item }: { item: ProjectItem }) {
  return (
    <>
      {item.projectName !== undefined && (
        <span className="rr-lrow-sub" data-mark="project-name">
          {item.projectName}
        </span>
      )}
      {item.open && (
        <span className="rr-lrow-sub" data-mark="open">
          open
        </span>
      )}
      {item.dirty && (
        <Tooltip text="Unsaved edits">
          <span aria-hidden="true">●</span>
        </Tooltip>
      )}
      {item.error && (
        <Tooltip text="Compile error">
          <span aria-hidden="true" data-mark="error" className="text-vj-state-danger-fg font-bold">
            !
          </span>
        </Tooltip>
      )}
    </>
  );
}

export function ProjectPanel({
  functions,
  activeId,
  dirtyIds,
  errorIds,
  onSelect,
}: ProjectPanelProps) {
  const [listing, setListing] = useState<ProjectTreeListing | null>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(loadCollapsed);
  const [view, setView] = useState<ViewMode>(loadView);
  const [treeHidden, setTreeHidden] = useState<boolean>(() => readStored(TREE_HIDDEN_KEY) === true);
  const [narrowTreeOpen, setNarrowTreeOpen] = useState(false);
  const [width, setWidth] = useState(0);
  const [chosenFolder, setChosenFolder] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<TypeFilter>('all');
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [opError, setOpError] = useState<string | null>(null);
  const [opStatus, setOpStatus] = useState<string | null>(null);
  const [newScene, setNewScene] = useState<NewScene | null>(null);
  const busy = useRef(false);
  const listGate = useRef(createLatestGate());
  const activateGuard = useRef(createActivateGuard());
  const confirmOpen = useRef(false);
  const pendingFocus = useRef<string | null>(null);
  const renameRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef(new Map<string, HTMLDivElement>());
  // U08: the recordings are the window's shared list (capture/source-store.ts, also the Source
  // panel's), not a second listing
  const { recordings, listError } = useSource();
  const post = useEngineEvent('hud.tick')?.engine.post;
  const lutInUse = typeof post?.['grade.lut.path'] === 'string' ? post['grade.lut.path'] : '';
  const sceneView = useEditorScene();
  const sceneName = sceneView?.store.name ?? null;

  const refresh = useCallback(async (): Promise<void> => {
    void refreshRecordingsSourceStore(getSourceStore());
    const list = window.api?.assets?.listTree();
    if (!list) return;
    // PF03 C8: only the newest listing is applied (an older walk resolving later is dropped)
    await latestOnly(
      listGate.current,
      list,
      (l) => {
        setListing(l);
        setError(null);
      },
      (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
    );
  }, []);
  // on mount, and when the function set (an SDF map file appears) or the open scene changes
  useEffect(() => void refresh(), [refresh, functions.length, sceneName]);
  // a sketch file changed on disk: list again (the watcher events main already sends)
  useEffect(() => window.api?.sketch?.onExternalChange(() => void refresh()), [refresh]);
  // CA2: a file added to / removed from `audio/` (main watches it): list again
  useEffect(() => {
    const api = window.api?.audioFiles;
    if (!api) return;
    void api.get().catch(() => {}); // starts main's watcher; the snapshots follow
    return api.onSnapshot(() => void refresh());
  }, [refresh]);
  // M4U: the same for `textures/`
  useEffect(() => {
    const api = window.api?.textures;
    if (!api) return;
    void api.files().catch(() => {});
    return api.onSnapshot(() => void refresh());
  }, [refresh]);
  // files dropped from Finder: CA2 (decision 0037 §2.1) audio into `audio/`, M4U images into `textures/`
  const onOsDrop = useCallback(
    async (e: ReactDragEvent<HTMLDivElement>) => {
      const r = await dropOsFiles(e);
      if (!r) return;
      const m = importMessages(r);
      // an error hides the status line: it says what was copied too
      setOpError(m.error && m.status ? `${m.status}; ${m.error}` : m.error);
      setOpStatus(m.status);
      if (r.ok && r.imported.length > 0) await refresh();
    },
    [refresh],
  );

  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const narrow = width < NARROW_PX;
  const treeShown = narrow ? narrowTreeOpen : !treeHidden;

  const entries = useMemo(() => listing?.entries ?? [], [listing]);
  const projectName = listing?.projectName ?? null;
  const folder = useMemo(() => resolveFolder(entries, chosenFolder), [entries, chosenFolder]);
  const searching = query.trim() !== '';

  const folders = useMemo(
    () => folderRows(entries, { projectName, collapsed }),
    [entries, projectName, collapsed],
  );
  const items = useMemo(
    () =>
      visibleItems(
        entries,
        { folder, query, filter },
        { functions, activeId, dirtyIds, errorIds, sceneName, projectName },
        recordings,
      ),
    [
      entries,
      folder,
      query,
      filter,
      functions,
      activeId,
      dirtyIds,
      errorIds,
      sceneName,
      projectName,
      recordings,
    ],
  );
  const selectedIndex = items.findIndex((i) => i.path === selected);

  // PB02: focus the new / renamed item once the listing shows it
  useEffect(() => {
    const want = pendingFocus.current;
    if (want === null) return;
    const el = optionRefs.current.get(want);
    if (!el) return;
    pendingFocus.current = null;
    el.focus({ preventScroll: false });
  }, [items, editing]);
  // PB02: the rename field takes the focus, the name (not the extension) selected
  const editingPath = editing?.path ?? null;
  useEffect(() => {
    const el = renameRef.current;
    if (!el || editingPath === null) return;
    el.focus();
    el.setSelectionRange(0, nameStemLength(el.value));
  }, [editingPath]);

  const toggleCollapsed = (path: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(path)) next.add(path);
      store(COLLAPSED_KEY, [...next]);
      return next;
    });

  const openFolder = (path: string) => {
    setChosenFolder(path);
    setQuery('');
    setSelected(null);
  };

  /** The one activation seam (PB04, UE5: double-click / Enter; a click only selects). */
  const activate = (item: ProjectItem) => {
    setOpError(null);
    setOpStatus(null);
    const capture = window.api?.capture;
    void activateProjectItem(activateGuard.current, item, {
      openFolder,
      showFunction: (id) => {
        onSelect(id);
        // PF03 F2: like the Inspector's Edit and the Frame Debugger: the Code tab comes forward
        execCommand(getWindowCommands(), 'panel.show', { id: PANEL_IDS.code });
      },
      showMaterial: (id) => selectMaterial(getAppSelection(), id),
      showPost: (id) => selectPostFile(getAppSelection(), id),
      applyLut: (path) => applyLut(sceneView, path),
      openScene,
      play: capture ? (file) => capture.play({ file, loop: true }) : null,
      error: setOpError,
      status: setOpStatus,
    });
  };

  const select = (item: ProjectItem, focus: boolean) => {
    setSelected(item.path);
    if (focus) optionRefs.current.get(item.path)?.focus();
  };

  /** Tiles per row, read from the layout (the list view is one column). */
  const columns = (): number => {
    if (view === 'list') return 1;
    const els = items.map((i) => optionRefs.current.get(i.path)).filter((e) => e !== undefined);
    const top = els[0]?.offsetTop;
    const n = els.findIndex((e) => e.offsetTop !== top);
    return n < 0 ? els.length : n;
  };

  const onContentsKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (editing) return; // the rename field handles its own keys
    const sel = selectedIndex >= 0 ? items[selectedIndex] : undefined;
    if (isContextMenuKey(e)) {
      e.preventDefault();
      if (sel) openMenu({ kind: 'item', item: sel }, optionRefs.current.get(sel.path) ?? null);
      else openMenu({ kind: 'folder', folder, from: 'contents' }, e.currentTarget);
      return;
    }
    if (e.key === 'F2' && sel) {
      e.preventDefault();
      const entry = fileMenuEntries({ kind: 'item', item: sel }, menuCtx).find(
        (x) => x.action === 'rename',
      );
      if (entry?.enabled) startRename(sel.path);
      else if (entry?.reason) setOpError(`${sel.name} cannot be renamed: ${entry.reason}`);
      return;
    }
    if (MOVE_KEYS.includes(e.key)) {
      e.preventDefault();
      const next = moveSelection(selectedIndex, e.key as MoveKey, columns(), items.length);
      const item = items[next];
      if (item) select(item, true);
    } else if (e.key === 'Enter' && selectedIndex >= 0) {
      e.preventDefault();
      activate(items[selectedIndex]!);
    }
  };

  const setViewMode = (v: ViewMode) => {
    setView(v);
    store(VIEW_KEY, v);
  };

  const toggleTree = () => {
    if (narrow) setNarrowTreeOpen((x) => !x);
    else
      setTreeHidden((x) => {
        store(TREE_HIDDEN_KEY, !x);
        return !x;
      });
  };

  // PB02: who references a file (the open scene's objects, the editable functions' files)
  const refs = useMemo(
    () => [
      ...(sceneView ? sceneFileRefs([sceneView.scene, sceneView.runtime], appSceneRegistry) : []),
      ...functionFileRefs(functions),
    ],
    [sceneView, functions],
  );
  const files = window.api?.project?.files;
  /** PF01: the open scene + functions (in memory) and every other saved scene (main's scan). */
  const allRefs = async () => {
    const scanned = files?.references ? await files.references().catch(() => null) : null;
    return mergeFileRefs([...refs, ...timelineRefs(getTimelineDocs())], scanned, sceneName);
  };
  /** PF01: tell the Code tabs whose file `path` took away (their next Save says so): Delete only. */
  const markGoneFunctions = (path: string, to: string | null) => {
    for (const g of goneFunctionFiles(path, to, functions)) {
      fileGoneFunctionSessions(getFunctionSessions(), g.id, g.note);
      appendConsoleLog(getConsoleLog(), {
        level: 'warn',
        source: 'file',
        message: `${g.label}: ${g.note}; its Code tab asks again before saving to the old name`,
      });
    }
  };
  const menuCtx = { sceneName, platform: currentPlatform(), isWindows: isWindowsPlatform() };
  /** PF03 F8: the scene names of scenes/ (New Scene refuses an existing one). */
  const sceneNames = useMemo(
    () =>
      entries
        .filter((e) => e.kind === 'file' && parentPath(e.path) === 'scenes')
        .map((e) => baseOf(e.path))
        .filter((n) => n.endsWith(SCENE_SUFFIX))
        .map((n) => n.slice(0, -SCENE_SUFFIX.length)),
    [entries],
  );
  /** PF03 F8: run the existing `scene.new` command with the typed name (it opens the scene). */
  const submitNewScene = () => {
    const ns = newScene;
    if (!ns) return;
    const name = ns.value.trim();
    const problem = newSceneNameProblem(name, sceneNames);
    if (problem) return setNewScene({ ...ns, problem });
    if (!execCommand(getWindowCommands(), SCENE_COMMANDS.new, name))
      return setNewScene({ ...ns, problem: 'New Scene is not available now' });
    setNewScene(null);
    setOpStatus(`Creating scenes/${name}${SCENE_SUFFIX}`);
  };
  const cancelNewScene = () => {
    const ns = newScene;
    setNewScene(null);
    ns?.returnTo?.focus();
  };

  /** Run one file operation at a time; a thrown error (a refused payload) is shown like a reason. */
  const runOp = async (op: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    setOpError(null);
    setOpStatus(null);
    try {
      await op();
    } catch (e) {
      setOpError(e instanceof Error ? e.message : String(e));
    } finally {
      busy.current = false;
    }
  };

  /** After an operation: list again, show `path`'s folder (`show`), select and focus it. */
  const settle = async (path: string, opts: { edit: boolean; show: boolean }) => {
    await refresh();
    if (opts.show) setChosenFolder(parentPath(path));
    setSelected(path);
    pendingFocus.current = path;
    if (opts.edit) setEditing({ path, value: baseOf(path), problem: null });
  };

  const ask = (c: Confirm) => {
    confirmOpen.current = true;
    setConfirm(c);
  };
  const closeConfirm = () => {
    confirmOpen.current = false;
    setConfirm(null);
  };

  const startRename = (path: string) => {
    setOpError(null);
    if (!entries.some((e) => e.path === path)) return;
    // a tree folder (or a search hit) is renamed where it is listed: its parent folder
    if (!searching) setChosenFolder(parentPath(path));
    setSelected(path);
    setEditing({ path, value: baseOf(path), problem: null });
  };

  const cancelRename = (refocus: boolean) => {
    const path = editing?.path ?? null;
    setEditing(null);
    if (refocus && path !== null) {
      pendingFocus.current = path;
      optionRefs.current.get(path)?.focus();
    }
  };

  const submitRename = () => {
    const ed = editing;
    if (!ed || !files) return;
    if (ed.value === baseOf(ed.path)) return cancelRename(true);
    const problem = renameProblem(ed.path, ed.value, entries);
    if (problem) return setEditing({ ...ed, problem });
    const item: RenamedItem = { from: ed.path, to: joinPath(parentPath(ed.path), ed.value) };
    // PB06: a new name a reference (an SDF map, a LUT) or a function's file could not load, or
    // an open scene that cannot take the edit now, is refused before anything is renamed
    const store = sceneView?.store ?? null;
    const blocked =
      functionRenameProblem(item, functions) ??
      renameDraftProblem(getFunctionRegistry(), getFunctionSessions(), item) ??
      (store ? renameFileRefsProblem(store, item) : null);
    if (blocked) return setEditing({ ...ed, problem: blocked });
    const run = () =>
      runOp(async () => {
        // the open scene's file is written first, so what main reads and switches is current
        await flushEditorScene();
        await idleDocEdit(pageMaterialEdit()); // M4R: its edits go out under the old name
        const r = await files.rename(ed.path, ed.value, fixedFunctionFiles(getFunctionRegistry()));
        if (!r.ok) {
          setEditing({ ...ed, problem: r.reason });
          renameRef.current?.focus();
          return;
        }
        setEditing(null);
        const to = { from: ed.path, to: r.path };
        // M4R: first, so that no frame and no screen has the new name without its values and steps
        await moveRenamedDoc(to, getEngineClient(), (message) =>
          appendConsoleLog(getConsoleLog(), { level: 'warn', source: 'file', message }),
        );
        followRenamedMaterial(getAppSelection(), to);
        followRenamedPostFile(getAppSelection(), to);
        // the open scene follows in memory: one undo step, saved by the autosave (flushed now)
        const open = store ? renameFileRefs(store, to) : { ok: true as const, count: 0 };
        if (open.ok && open.count > 0) await flushEditorScene();
        // the Code tabs follow the new file name (no refused Save, nothing re-created)
        const followed = followRenamedFunctions(getFunctionRegistry(), getFunctionSessions(), to);
        for (const f of followed)
          appendConsoleLog(getConsoleLog(), {
            level: 'info',
            source: 'file',
            message: `${f.label}: follows ${f.from} -> ${f.to}`,
          });
        // PB07 / F4R: the engine goes on with the text it APPLIED (saved or not) under the new id;
        // the scene's references went first
        await moveRenamedFunctions(
          followed,
          (from, next) => getEngineClient().request('function.rename', { from, to: next }),
          (message) =>
            appendConsoleLog(getConsoleLog(), { level: 'warn', source: 'file', message }),
        );
        // G5P4: the params of a renamed post file have new ids: the timelines' tracks follow
        const timelines = await renameTimelines(getTimelineDocs(), to);
        const out = renameOutcome({
          timelines,
          from: to.from,
          to: to.to,
          openCount: open.ok ? open.count : 0,
          openProblem: open.ok ? null : open.reason,
          refs: r.refs ?? null,
          sceneName,
        });
        appendConsoleLog(getConsoleLog(), {
          level: 'info',
          source: 'file',
          message: out.status,
        });
        for (const m of out.problems)
          appendConsoleLog(getConsoleLog(), { level: 'warn', source: 'file', message: m });
        // the folder shown (or one above it) was renamed: follow it
        if (isWithin(chosenFolder, ed.path))
          setChosenFolder(r.path + chosenFolder.slice(ed.path.length));
        await settle(r.path, { edit: false, show: !searching });
        // after settle: it must not clear what the Rename says
        setOpStatus(out.status);
        if (out.problems.length > 0) setOpError(out.problems.join(' '));
      });
    void allRefs().then((all) => {
      const warning = renameWarning(ed.path, all.refs, all.incomplete, item.to);
      if (!warning) return void run();
      ask({
        message: warning,
        ok: 'Rename',
        run,
        cancel: () => renameRef.current?.focus(),
      });
    });
  };

  const deletePath = (path: string) => {
    if (!files) return;
    const dir = entries.some((e) => e.path === path && e.kind === 'dir');
    const run = () =>
      runOp(async () => {
        const r = await files.trash([path]);
        if (!r.ok) return setOpError(r.reason);
        markGoneFunctions(path, null);
        dropDeletedMaterial(getAppSelection(), path);
        dropDeletedPostFile(getAppSelection(), path);
        setSelected(null);
        setOpStatus(`Moved ${path} to the trash`);
        await refresh();
      });
    void allRefs().then((all) => {
      // M2d: a mesh that names no material uses `default` only when the project has it
      const used = all.refs.filter((r) => !r.implicit || entries.some((e) => e.path === r.path));
      const question = deleteQuestion([{ path, dir }], used, all.incomplete);
      if (!question) return void run();
      ask({ message: question, ok: 'Move to Trash', run, cancel: () => undefined });
    });
  };

  const runMenu = (
    target: MenuTarget,
    action: FileMenuAction,
    alt: boolean,
    returnTo: HTMLElement | null,
  ) => {
    if (!files) return;
    const folder = newItemFolder(target);
    const path = editablePath(target);
    if (action === 'new-folder' || action === 'new-shader') {
      if (folder === null) return;
      void runOp(async () => {
        const r = await (action === 'new-folder'
          ? files.newFolder(folder)
          : files.newShader(folder));
        if (!r.ok) return setOpError(r.reason);
        setQuery('');
        await settle(r.path, { edit: true, show: true });
      });
    } else if (action === 'new-material') {
      void runOp(async () => {
        const name = freeMaterialName(entries.flatMap((e) => materialIdOfPath(e.path) ?? []));
        const r = await createMaterialFile(getEngineClient(), name);
        if (!r.ok) return setOpError(r.reason);
        selectMaterial(getAppSelection(), name);
        setQuery('');
        await settle(materialPath(name), { edit: true, show: true });
      });
    } else if (action === 'new-scene') {
      setOpError(null);
      setNewScene({
        value: freeSceneName(sceneNames),
        problem: null,
        returnTo,
      });
    } else if (action === 'place') {
      // PF03 F7: the keyboard / menu equivalent of the drag into the Hierarchy (its root)
      const p = target.kind === 'item' ? dragPayloadOf(target.item) : null;
      if (!p) return;
      const r = placeProjectItem(p, sceneView?.store ?? null);
      setOpStatus(null);
      if (r.ok) setOpStatus(`Placed ${p.path} in the scene`);
      else setOpError(`${baseOf(p.path)}: ${r.reason}`);
    } else if (action === 'rename') {
      if (path !== null) startRename(path);
    } else if (action === 'delete') {
      if (path !== null) deletePath(path);
    } else if (action === 'reveal') {
      void runOp(async () => {
        const r = await files.reveal(fileTarget(target));
        if (!r.ok) setOpError(r.reason);
      });
    } else {
      const absolute = action === 'copy-absolute-path' || alt;
      void runOp(async () => {
        const r = await files.copyPath(fileTarget(target), absolute);
        if (!r.ok) setOpError(r.reason);
        else setOpStatus(`Copied ${r.path}`);
      });
    }
  };

  const openMenu = (target: MenuTarget, at: { x: number; y: number } | HTMLElement | null) => {
    const returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    let x = 0;
    let y = 0;
    if (at instanceof HTMLElement) {
      const r = at.getBoundingClientRect();
      x = r.left + Math.min(16, r.width / 2);
      y = r.top + Math.min(16, r.height / 2);
    } else if (at) ({ x, y } = at);
    setMenu({ target, x, y, returnTo });
  };

  const closeMenu = (refocus: boolean) => {
    const m = menu;
    setMenu(null);
    if (refocus) m?.returnTo?.focus();
  };

  const onContentsContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const el = (e.target as Element).closest<HTMLElement>('[data-item-path]');
    const item = el ? items.find((i) => i.path === el.dataset['itemPath']) : undefined;
    const at =
      e.clientX === 0 && e.clientY === 0 ? (el ?? e.currentTarget) : { x: e.clientX, y: e.clientY };
    if (item) {
      select(item, true);
      openMenu({ kind: 'item', item }, at);
    } else openMenu({ kind: 'folder', folder, from: 'contents' }, at);
  };

  const shownError = error ?? listError;
  const crumbs = breadcrumb(folder, projectName);
  const emptyText = searching
    ? 'no matches'
    : filter !== 'all'
      ? `no ${assetTypeInfo(filter).label} items here`
      : folder === RECORDINGS_FOLDER
        ? 'none yet'
        : 'empty folder';

  /** The item's name, or (PB02) the inline rename field. */
  const nameNode = (item: ProjectItem, className: string) =>
    editing?.path === item.path ? (
      <TextField
        ref={renameRef}
        invalid={editing.problem !== null}
        aria-label={`New name for ${item.name}`}
        aria-describedby={editing.problem ? 'project-op-error' : undefined}
        data-testid="project-rename-input"
        value={editing.value}
        onChange={(e) => setEditing({ ...editing, value: e.target.value, problem: null })}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') {
            e.preventDefault();
            submitRename();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            cancelRename(true);
          }
        }}
        onBlur={() => {
          // the confirm question takes the focus; a busy submit keeps the field too
          if (!confirmOpen.current && !busy.current) cancelRename(false);
        }}
      />
    ) : (
      <span className={className}>{item.name}</span>
    );

  const renderItem = (item: ProjectItem, index: number) => {
    const isSel = item.path === selected;
    const tabbable = selectedIndex < 0 ? index === 0 : isSel;
    const grey =
      item.inert &&
      item.kind !== 'scene' &&
      item.kind !== 'project' &&
      item.folder !== RECORDINGS_FOLDER;
    const current =
      item.active || item.open || (item.lutPath !== undefined && item.lutPath === lutInUse);
    const color =
      item.kind === 'dir' ? FOLDER_COLOR : assetTypeInfo(item.assetType ?? 'other').color;
    const where = searching ? folderLabel(item.folder, projectName) : null;
    const payload = dragPayloadOf(item);
    const attrs = {
      ref: (el: HTMLDivElement | null) => {
        if (el) optionRefs.current.set(item.path, el);
        else optionRefs.current.delete(item.path);
      },
      role: 'option' as const,
      selected: isSel,
      current,
      inert: grey,
      tabIndex: tabbable ? 0 : -1,
      'data-item-path': item.path,
      'data-kind': item.kind,
      'data-reason': item.reason,
      // PF03 F6: the reason the tooltip gives is also the item's accessible description
      ...(item.reason !== undefined ? { 'aria-description': item.reason } : {}),
      ...(item.kind === 'dir'
        ? { 'data-item-folder': item.path }
        : { 'data-file-path': item.path }),
      ...(item.functionId !== undefined
        ? { 'data-function-id': item.functionId, 'data-error': item.error || undefined }
        : {}),
      ...(item.lutPath !== undefined ? { 'data-lut-path': item.lutPath } : {}),
      ...(item.functionId !== undefined
        ? {
            'aria-label': `${item.path}${item.dirty ? ', unsaved' : ''}${item.error ? ', compile error' : ''}`,
          }
        : {}),
      // focus and selection are one (Tab / a click / the arrow keys): Enter acts on what has focus
      onFocus: () => setSelected(item.path),
      // PB04 (UE5 Content Browser): a click selects, a double-click acts
      onClick: () => {
        select(item, false);
        // M3c: the Inspector shows it (the focus passing over the file does not choose it)
        if (item.materialId !== undefined) selectMaterial(getAppSelection(), item.materialId);
        if (item.postId !== undefined) selectPostFile(getAppSelection(), item.postId);
      },
      onDoubleClick: () => {
        select(item, false);
        activate(item);
      },
      // PB04 (Q123): files drag onto the Scene view / Hierarchy / Details fields (project-dnd.ts)
      ...(payload && editing?.path !== item.path
        ? {
            draggable: true,
            'data-draggable': '',
            onDragStart: (e: ReactDragEvent<HTMLDivElement>) => {
              select(item, false);
              startProjectDrag(e, payload);
              setDragPreview(e, item.name); // UI03: the kit chip, not the OS ghost
            },
            onDragEnd: () => endProjectDrag(),
          }
        : {}),
    };
    // PF03 F9: greyed = the inert token (>= 4.5:1), the strip / icon keep their own colours
    const sub = grey ? 'rr-lrow-sub rr-lrow-sub-inert' : 'rr-lrow-sub';
    if (view === 'tiles')
      return (
        <Tooltip key={item.path} text={itemTitle(item)}>
          <ListRow {...attrs} variant="tile" className="rr-tile rr-inset">
            <div className="flex h-9 items-center justify-center">
              <AssetIcon
                type={item.kind === 'dir' ? 'folder' : (item.assetType ?? 'other')}
                size={26}
              />
            </div>
            {/* Q121: the thin type-colour strip (UE5's asset colour bar) */}
            <div className="rr-strip" style={{ background: color }} data-strip="" />
            {nameNode(item, 'mt-0.5 line-clamp-2 break-all text-center leading-tight')}
            <span className={`text-vj-xs truncate text-center ${sub}`}>
              {where ?? item.detail ?? typeLabel(item)}
            </span>
            <span className="text-vj-xs flex justify-center gap-1 empty:hidden">
              <Marks item={item} />
            </span>
          </ListRow>
        </Tooltip>
      );
    const modified = formatModified(item.mtimeMs);
    return (
      <Tooltip key={item.path} text={itemTitle(item)}>
        <ListRow {...attrs} variant="row" className="rr-list-item rr-inset">
          <div className="rr-strip-v" style={{ background: color }} data-strip="" />
          <AssetIcon type={item.kind === 'dir' ? 'folder' : (item.assetType ?? 'other')} />
          {narrow ? (
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="flex min-w-0 items-center gap-1">
                {nameNode(item, 'min-w-0 flex-1 truncate')}
                <Marks item={item} />
              </span>
              <span className={`text-vj-xs truncate ${sub}`}>
                {[where, item.detail ?? typeLabel(item), modified].filter(Boolean).join(' · ')}
              </span>
            </div>
          ) : (
            <>
              <span className="flex min-w-0 flex-1 items-center gap-1">
                {nameNode(item, 'min-w-0 truncate')}
                {where !== null && <span className={`truncate ${sub}`}>{where}</span>}
                <Marks item={item} />
              </span>
              <span className={`w-24 flex-none truncate ${sub}`}>
                {item.detail ?? typeLabel(item)}
              </span>
              <span className={`w-28 flex-none truncate tabular-nums ${sub}`}>{modified}</span>
            </>
          )}
        </ListRow>
      </Tooltip>
    );
  };

  return (
    <div
      ref={rootRef}
      className="bg-vj-panel text-vj-panel-fg flex h-full flex-col overflow-hidden text-xs"
      data-slot="project-panel"
      data-narrow={narrow || undefined}
      onDragOver={(e) => void overOsFiles(e)}
      onDragLeave={leaveProjectDrop}
      onDrop={(e) => void onOsDrop(e)}
    >
      <div className="flex flex-none flex-wrap items-center gap-1 px-2 pt-1">
        <Button
          aria-expanded={treeShown}
          aria-controls="project-folders"
          data-testid="project-folders-toggle"
          tip={treeShown ? 'Hide the folder tree' : 'Show the folder tree'}
          onClick={toggleTree}
        >
          Folders
        </Button>
        <TextField
          className="min-w-0 flex-1 basis-24"
          placeholder="Search project"
          aria-label="Search the project by name"
          data-testid="project-search"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setSelected(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && query !== '') {
              e.preventDefault();
              setQuery('');
            }
          }}
        />
        <Select
          aria-label="Type filter"
          testId="project-type-filter"
          value={filter}
          options={[
            { value: 'all', label: 'All types' },
            ...ASSET_TYPES.map((t) => ({ value: t.id, label: t.label })),
          ]}
          onChange={(v) => {
            setFilter(v as TypeFilter);
            setSelected(null);
          }}
        />
        <div role="group" aria-label="View" className="rr-segmented">
          {(['tiles', 'list'] as const).map((v) => (
            <Button
              key={v}
              aria-pressed={view === v}
              data-testid={`project-view-${v}`}
              variant={view === v ? 'primary' : 'default'}
              onClick={() => setViewMode(v)}
            >
              {v === 'tiles' ? 'Tiles' : 'List'}
            </Button>
          ))}
        </div>
        <Button tip="List the project folder and the recordings again" onClick={refresh}>
          Refresh
        </Button>
      </div>
      <nav
        aria-label="Folder path"
        className="flex flex-none flex-wrap items-center gap-0.5 px-2 pt-1"
        data-slot="project-breadcrumb"
      >
        {crumbs.map((c, i) => (
          <span key={c.path} className="flex min-w-0 items-center gap-0.5">
            {i > 0 && (
              <span aria-hidden="true" className={MUTED}>
                ›
              </span>
            )}
            <Button
              variant="ghost"
              data-crumb-path={c.path}
              aria-current={i === crumbs.length - 1 && !searching ? 'location' : undefined}
              className={`rr-crumb ${i === crumbs.length - 1 ? 'text-vj-fg' : MUTED}`}
              onClick={() => openFolder(c.path)}
            >
              {c.name}
            </Button>
          </span>
        ))}
        {searching && <span className={MUTED}>· search results</span>}
      </nav>
      {shownError && (
        <p className="flex-none px-2 text-vj-state-danger-fg" data-slot="project-error">
          {shownError}
        </p>
      )}
      {(opError ?? editing?.problem) && (
        <p
          id="project-op-error"
          role="alert"
          className="flex-none px-2 text-vj-state-danger-fg"
          data-slot="project-op-error"
        >
          {editing?.problem ?? opError}
        </p>
      )}
      {opStatus && !opError && !editing?.problem && (
        <p
          role="status"
          className={`flex-none truncate px-2 ${MUTED}`}
          data-slot="project-op-status"
        >
          {opStatus}
        </p>
      )}
      {newScene && (
        <NewSceneStrip
          value={newScene.value}
          problem={newScene.problem}
          onChange={(value) => setNewScene({ ...newScene, value, problem: null })}
          onSubmit={submitNewScene}
          onCancel={cancelNewScene}
        />
      )}
      {confirm && (
        <ConfirmStrip
          confirm={confirm}
          onDone={(ok) => {
            const c = confirm;
            closeConfirm();
            if (ok) void c.run();
            else c.cancel();
          }}
        />
      )}
      <div className={`flex min-h-0 flex-1 ${narrow ? 'flex-col' : 'flex-row'} pt-1`}>
        {treeShown && (
          <nav
            id="project-folders"
            aria-label="Folders"
            data-slot="project-folders"
            className={`rr-folder-pane rr-list-scope ${narrow ? 'rr-folder-pane-narrow' : ''}`}
          >
            <ul>
              {folders.map((f) => (
                <li
                  key={f.path}
                  className="rr-folder-li"
                  style={{ '--rr-depth': f.depth } as CSSProperties}
                >
                  {f.hasChildren && f.path !== '' ? (
                    <ListRow
                      as="button"
                      data-folder-path={f.path}
                      aria-expanded={f.expanded}
                      aria-label={`${f.expanded ? 'Collapse' : 'Expand'} ${f.path}`}
                      className="rr-tree-toggle rr-inset"
                      onClick={() => toggleCollapsed(f.path)}
                    >
                      <span aria-hidden="true">{f.expanded ? '▾' : '▸'}</span>
                    </ListRow>
                  ) : (
                    <span className="rr-tree-toggle" />
                  )}
                  <Tooltip
                    text={
                      f.virtual
                        ? 'The recordings the Source panel plays (app data, not the project)'
                        : f.path || f.name
                    }
                  >
                    <ListRow
                      as="button"
                      variant="tree"
                      data-tree-path={f.path}
                      current={!searching && f.path === folder}
                      className={`rr-folder-row rr-inset ${f.virtual ? 'mt-1' : ''}`}
                      onClick={() => openFolder(f.path)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        openMenu(
                          { kind: 'folder', folder: f.path, from: 'tree' },
                          e.clientX === 0 && e.clientY === 0
                            ? e.currentTarget
                            : { x: e.clientX, y: e.clientY },
                        );
                      }}
                      onKeyDown={(e) => {
                        const t: MenuTarget = { kind: 'folder', folder: f.path, from: 'tree' };
                        if (isContextMenuKey(e)) {
                          e.preventDefault();
                          openMenu(t, e.currentTarget);
                        } else if (e.key === 'F2') {
                          e.preventDefault();
                          const r = fileMenuEntries(t, menuCtx).find((x) => x.action === 'rename');
                          if (r?.enabled) startRename(f.path);
                          else if (r?.reason)
                            setOpError(`${f.name} cannot be renamed: ${r.reason}`);
                        }
                      }}
                    >
                      <AssetIcon type={f.virtual ? 'recording' : 'folder'} size={14} />
                      <span className="min-w-0 flex-1 truncate">{f.name}</span>
                    </ListRow>
                  </Tooltip>
                </li>
              ))}
            </ul>
          </nav>
        )}
        <div
          className="min-h-0 min-w-0 flex-1 overflow-auto px-1 pb-1"
          data-slot="project-contents"
          data-folder={folder}
          data-view={view}
          data-searching={searching || undefined}
          onContextMenu={onContentsContextMenu}
        >
          {listing === null && folder !== RECORDINGS_FOLDER ? null : items.length === 0 ? (
            <p className={`px-2 py-0.5 ${MUTED}`} data-slot="project-empty">
              {emptyText}
            </p>
          ) : (
            <>
              {view === 'list' && !narrow && (
                <div aria-hidden="true" className={`rr-list-head text-vj-xs ${MUTED}`}>
                  <span className="rr-strip-slot" />
                  <span className="w-4" />
                  <span className="flex-1">Name</span>
                  <span className="w-24">Type</span>
                  <span className="w-28">Modified</span>
                </div>
              )}
              <ListBox
                aria-label={
                  searching ? 'Search results' : `Contents of ${folderLabel(folder, projectName)}`
                }
                aria-orientation={view === 'list' ? 'vertical' : undefined}
                className={
                  view === 'tiles' ? 'flex flex-wrap content-start gap-1' : 'flex flex-col'
                }
                onKeyDown={onContentsKey}
              >
                {items.map(renderItem)}
              </ListBox>
            </>
          )}
          {listing?.truncated && (
            <p className={`px-2 py-0.5 ${MUTED}`} data-slot="project-truncated">
              the folder is large: the list is cut short
            </p>
          )}
        </div>
      </div>
      <section
        aria-label="Set list"
        data-slot="project-set-list"
        className="border-vj-panel-border flex flex-none items-center gap-2 border-t px-2 py-1"
      >
        <h3 className={`text-vj-xs font-semibold uppercase ${MUTED}`}>Set list</h3>
        <Button disabled>Set list — later</Button>
      </section>
      {menu && (
        <ProjectFileMenu
          key={`${menu.target.kind}:${pathMenuFor(menu.target)}`}
          entries={fileMenuEntries(menu.target, menuCtx)}
          x={menu.x}
          y={menu.y}
          forPath={pathMenuFor(menu.target)}
          onRun={(action, alt) => {
            const t = menu.target;
            const back = menu.returnTo;
            closeMenu(
              action !== 'rename' &&
                action !== 'new-folder' &&
                action !== 'new-shader' &&
                action !== 'new-scene',
            );
            runMenu(t, action, alt, back);
          }}
          onClose={closeMenu}
        />
      )}
    </div>
  );
}

/** PF03 F8: the name of a New Scene (Enter = `scene.new <name>`, Escape = cancel). */
function NewSceneStrip(p: {
  value: string;
  problem: string | null;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  return (
    <form
      role="group"
      aria-label="New scene"
      data-slot="project-new-scene"
      className="rr-strip-box"
      onSubmit={(e) => {
        e.preventDefault();
        p.onSubmit();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          p.onCancel();
        }
      }}
    >
      <label className="flex min-w-0 flex-1 items-center gap-1 text-vj-fg">
        <span className="flex-none">scenes/</span>
        <TextField
          ref={ref}
          className="flex-1"
          invalid={p.problem !== null}
          aria-label="New scene name"
          aria-describedby={p.problem ? 'project-new-scene-problem' : undefined}
          data-testid="project-new-scene-name"
          value={p.value}
          onChange={(e) => p.onChange(e.target.value)}
        />
        <span className="flex-none">{SCENE_SUFFIX}</span>
      </label>
      <Button type="submit" data-testid="project-new-scene-ok">
        Create
      </Button>
      <Button data-testid="project-new-scene-cancel" onClick={p.onCancel}>
        Cancel
      </Button>
      {p.problem && (
        <p
          id="project-new-scene-problem"
          role="alert"
          className="w-full text-vj-state-danger-fg"
          data-slot="project-new-scene-problem"
        >
          {p.problem}
        </p>
      )}
    </form>
  );
}

/** PB02: the one question before a Rename of a referenced file / a Delete (focus on the action). */
function ConfirmStrip({ confirm, onDone }: { confirm: Confirm; onDone: (ok: boolean) => void }) {
  const okRef = useRef<HTMLButtonElement>(null);
  useEffect(() => okRef.current?.focus(), []);
  return (
    <div
      role="alertdialog"
      aria-label="Confirm"
      aria-describedby="project-confirm-text"
      data-slot="project-confirm"
      className="rr-strip-box"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onDone(false);
        }
      }}
    >
      <p id="project-confirm-text" className="min-w-0 flex-1 text-vj-fg">
        {confirm.message}
      </p>
      <Button ref={okRef} data-testid="project-confirm-ok" onClick={() => onDone(true)}>
        {confirm.ok}
      </Button>
      <Button data-testid="project-confirm-cancel" onClick={() => onDone(false)}>
        Cancel
      </Button>
    </div>
  );
}
