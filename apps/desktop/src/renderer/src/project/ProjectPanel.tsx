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
 * Items: a type icon and a thin type-colour strip (project/asset-types.tsx). A click selects an
 * item and activates it (`activate`, the one seam PB02 / PB04 add double-click, drag and the
 * context menu to): a folder opens; a shader / SDF map with an editable function shows it in the
 * code editor (unsaved and compile-error marks from the function sessions); a `.cube` LUT one
 * level under the root loads as the grade LUT (P401: sets the winning Post Process Volume's LUT
 * file, one undo step; with no volume it loads it live through `grade.lut`); the open scene is
 * marked (opening another is PB03's); `project.json` shows the project's name; the rest is
 * greyed and its tooltip says why (RV01). Arrow keys move the selection inside the contents,
 * Enter activates it. The listing comes from main (read-only, bounded); it is read again on
 * demand, when a sketch file changes on disk, or the function / scene set changes: no polling.
 * The set list has a disabled placeholder.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { ProjectTreeListing } from '../../../shared/project-tree';
import { getSourceStore, refreshRecordingsSourceStore, useSource } from '../capture/source-store';
import type { EditableFunction } from '../editor/functions/registry';
import { getEngineClient, useEngineEvent } from '../host/engine-client';
import { POST_LUT_PATH_ID, postFieldPath, winningPostVolume } from '@render-riff/scene';
import { appSceneRegistry } from '../scene/app-registry';
import { setEntityValue } from '../scene/scene-edits';
import { useEditorScene, type EditorSceneView } from '../scene/use-editor-scene';
import { ASSET_TYPES, AssetIcon, FOLDER_COLOR, assetTypeInfo } from './asset-types';
import {
  RECORDINGS_FOLDER,
  RECORDINGS_FOLDER_NAME,
  breadcrumb,
  folderRows,
  formatModified,
  itemAction,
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

/** P401: the winning volume's LUT file (scene edit), else the live `grade.lut` command. */
function chooseLut(view: EditorSceneView | null, path: string): void {
  const vol = view ? winningPostVolume(view.scene, appSceneRegistry) : null;
  if (view && vol) {
    const at = ['actor', 'data', ...postFieldPath(POST_LUT_PATH_ID)];
    if (setEntityValue(view.store, vol.id, at, path, 'Set LUT file')) return;
  }
  getEngineClient().send({ type: 'grade.lut', path });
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

const FOCUS =
  'focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-[-1px] focus-visible:outline-[var(--vj-control-border)]';
const CONTROL = `rounded border border-[var(--vj-control-border)] bg-[var(--vj-control-bg)] px-1.5 py-0.5 text-[var(--vj-control-fg)] ${FOCUS}`;
const MUTED = 'text-[var(--vj-panel-fg-muted)]';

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
  if (item.lutPath !== undefined) return `Use ${item.lutPath} as the Post Process Volume's LUT`;
  const where = item.folder === RECORDINGS_FOLDER ? item.name : item.path;
  // RV01 (review try-out F6): an item that does nothing says why
  return item.reason ? `${where}: ${item.reason}` : where;
}

function Marks({ item }: { item: ProjectItem }) {
  return (
    <>
      {item.projectName !== undefined && (
        <span className={MUTED} data-mark="project-name">
          {item.projectName}
        </span>
      )}
      {item.open && (
        <span className={MUTED} data-mark="open">
          open
        </span>
      )}
      {item.dirty && (
        <span aria-hidden="true" title="Unsaved edits">
          ●
        </span>
      )}
      {item.error && (
        <span
          aria-hidden="true"
          title="Compile error"
          data-mark="error"
          className="font-bold text-[color:var(--vj-error-underline)]"
        >
          !
        </span>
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
  const rootRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef(new Map<string, HTMLDivElement>());
  // U08: the recordings are the window's shared list (capture/source-store.ts, also the Source
  // panel's), not a second listing
  const { recordings, listError } = useSource();
  const post = useEngineEvent('hud.tick')?.engine.post;
  const lutInUse = typeof post?.['grade.lut.path'] === 'string' ? post['grade.lut.path'] : '';
  const sceneView = useEditorScene();
  const sceneName = sceneView?.store.name ?? null;

  const refresh = useCallback(() => {
    void window.api?.assets?.listTree().then(
      (l) => {
        setListing(l);
        setError(null);
      },
      (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
    );
    void refreshRecordingsSourceStore(getSourceStore());
  }, []);
  // on mount, and when the function set (an SDF map file appears) or the open scene changes
  useEffect(refresh, [refresh, functions.length, sceneName]);
  // a sketch file changed on disk: list again (the watcher events main already sends)
  useEffect(() => window.api?.sketch?.onExternalChange(() => refresh()), [refresh]);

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

  /** The one activation seam (click / Enter today; PB02 / PB04 add double-click, drag, menu). */
  const activate = (item: ProjectItem) => {
    const a = itemAction(item);
    if (!a) return;
    if (a.kind === 'open-folder') openFolder(a.path);
    else if (a.kind === 'select-function') onSelect(a.id);
    else chooseLut(sceneView, a.path);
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

  const shownError = error ?? listError;
  const crumbs = breadcrumb(folder, projectName);
  const emptyText = searching
    ? 'no matches'
    : filter !== 'all'
      ? `no ${assetTypeInfo(filter).label} items here`
      : folder === RECORDINGS_FOLDER
        ? 'none yet'
        : 'empty folder';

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
    const attrs = {
      ref: (el: HTMLDivElement | null) => {
        if (el) optionRefs.current.set(item.path, el);
        else optionRefs.current.delete(item.path);
      },
      role: 'option',
      'aria-selected': isSel,
      'aria-current': current ? ('true' as const) : undefined,
      tabIndex: tabbable ? 0 : -1,
      title: itemTitle(item),
      'data-item-path': item.path,
      'data-kind': item.kind,
      'data-reason': item.reason,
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
      onClick: () => {
        select(item, false);
        activate(item);
      },
    };
    const tone = `${grey ? `${MUTED} opacity-60` : ''} ${
      isSel
        ? 'bg-[var(--vj-panel-header)] text-[var(--vj-fg)] outline outline-1 outline-offset-[-1px] outline-[var(--vj-control-border)]'
        : current
          ? 'bg-[var(--vj-panel-header)] text-[var(--vj-fg)]'
          : 'hover:bg-[var(--vj-panel-header)]'
    }`;
    if (view === 'tiles')
      return (
        <div
          key={item.path}
          {...attrs}
          className={`flex w-[84px] cursor-default flex-col items-stretch rounded px-1 pt-1 pb-1 ${FOCUS} ${tone}`}
        >
          <div className="flex h-9 items-center justify-center">
            <AssetIcon
              type={item.kind === 'dir' ? 'folder' : (item.assetType ?? 'other')}
              size={26}
            />
          </div>
          {/* Q121: the thin type-colour strip (UE5's asset colour bar) */}
          <div className="h-[3px] rounded-sm" style={{ background: color }} data-strip="" />
          <span className="mt-0.5 line-clamp-2 break-all text-center leading-tight">
            {item.name}
          </span>
          <span className={`truncate text-center text-[11px] ${MUTED}`}>
            {where ?? item.detail ?? typeLabel(item)}
          </span>
          <span className="flex justify-center gap-1 text-[11px] empty:hidden">
            <Marks item={item} />
          </span>
        </div>
      );
    const modified = formatModified(item.mtimeMs);
    return (
      <div
        key={item.path}
        {...attrs}
        className={`flex w-full cursor-default items-center gap-1.5 py-0.5 pr-2 pl-1 ${FOCUS} ${tone}`}
      >
        <div
          className="h-4 w-[3px] flex-none rounded-sm"
          style={{ background: color }}
          data-strip=""
        />
        <AssetIcon type={item.kind === 'dir' ? 'folder' : (item.assetType ?? 'other')} />
        {narrow ? (
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="flex min-w-0 items-center gap-1">
              <span className="min-w-0 flex-1 truncate">{item.name}</span>
              <Marks item={item} />
            </span>
            <span className={`truncate text-[11px] ${MUTED}`}>
              {[where, item.detail ?? typeLabel(item), modified].filter(Boolean).join(' · ')}
            </span>
          </div>
        ) : (
          <>
            <span className="flex min-w-0 flex-1 items-center gap-1">
              <span className="min-w-0 truncate">{item.name}</span>
              {where !== null && <span className={`truncate ${MUTED}`}>{where}</span>}
              <Marks item={item} />
            </span>
            <span className={`w-24 flex-none truncate ${MUTED}`}>
              {item.detail ?? typeLabel(item)}
            </span>
            <span className={`w-28 flex-none truncate tabular-nums ${MUTED}`}>{modified}</span>
          </>
        )}
      </div>
    );
  };

  return (
    <div
      ref={rootRef}
      className="bg-vj-panel text-vj-panel-fg flex h-full flex-col overflow-hidden text-xs"
      data-slot="project-panel"
      data-narrow={narrow || undefined}
    >
      <div className="flex flex-none flex-wrap items-center gap-1 px-2 pt-1">
        <button
          type="button"
          className={CONTROL}
          aria-expanded={treeShown}
          aria-controls="project-folders"
          data-testid="project-folders-toggle"
          title={treeShown ? 'Hide the folder tree' : 'Show the folder tree'}
          onClick={toggleTree}
        >
          Folders
        </button>
        <input
          type="search"
          className={`${CONTROL} min-w-0 flex-1 basis-24`}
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
        <select
          className={CONTROL}
          aria-label="Type filter"
          data-testid="project-type-filter"
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value as TypeFilter);
            setSelected(null);
          }}
        >
          <option value="all">All types</option>
          {ASSET_TYPES.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>
        <div role="group" aria-label="View" className="flex">
          {(['tiles', 'list'] as const).map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={view === v}
              data-testid={`project-view-${v}`}
              className={`${CONTROL} ${v === 'tiles' ? 'rounded-r-none' : 'rounded-l-none border-l-0'} ${
                view === v ? 'bg-[var(--vj-panel-header)] text-[var(--vj-fg)]' : ''
              }`}
              onClick={() => setViewMode(v)}
            >
              {v === 'tiles' ? 'Tiles' : 'List'}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={CONTROL}
          title="List the project folder and the recordings again"
          onClick={refresh}
        >
          Refresh
        </button>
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
            <button
              type="button"
              data-crumb-path={c.path}
              aria-current={i === crumbs.length - 1 && !searching ? 'location' : undefined}
              className={`max-w-[12rem] truncate rounded px-1 hover:bg-[var(--vj-panel-header)] ${FOCUS} ${
                i === crumbs.length - 1 ? 'text-[var(--vj-fg)]' : MUTED
              }`}
              onClick={() => openFolder(c.path)}
            >
              {c.name}
            </button>
          </span>
        ))}
        {searching && <span className={MUTED}>· search results</span>}
      </nav>
      {shownError && (
        <p
          className="flex-none px-2 text-[color:var(--vj-error-underline)]"
          data-slot="project-error"
        >
          {shownError}
        </p>
      )}
      <div className={`flex min-h-0 flex-1 ${narrow ? 'flex-col' : 'flex-row'} pt-1`}>
        {treeShown && (
          <nav
            id="project-folders"
            aria-label="Folders"
            data-slot="project-folders"
            className={`flex-none overflow-auto border-[var(--vj-panel-border)] pb-1 ${
              narrow ? 'max-h-[40%] border-b' : 'w-[38%] max-w-[240px] min-w-[120px] border-r'
            }`}
          >
            <ul>
              {folders.map((f) => (
                <li
                  key={f.path}
                  className="flex items-center"
                  style={{ paddingLeft: `${4 + f.depth * 12}px` }}
                >
                  {f.hasChildren && f.path !== '' ? (
                    <button
                      type="button"
                      data-folder-path={f.path}
                      aria-expanded={f.expanded}
                      aria-label={`${f.expanded ? 'Collapse' : 'Expand'} ${f.path}`}
                      className={`w-4 flex-none text-center ${FOCUS}`}
                      onClick={() => toggleCollapsed(f.path)}
                    >
                      <span aria-hidden="true">{f.expanded ? '▾' : '▸'}</span>
                    </button>
                  ) : (
                    <span className="w-4 flex-none" />
                  )}
                  <button
                    type="button"
                    data-tree-path={f.path}
                    aria-current={!searching && f.path === folder ? 'true' : undefined}
                    title={
                      f.virtual
                        ? 'The recordings the Source panel plays (app data, not the project)'
                        : f.path || f.name
                    }
                    className={`flex min-w-0 flex-1 items-center gap-1 py-0.5 pr-2 text-left ${FOCUS} ${
                      !searching && f.path === folder
                        ? 'bg-[var(--vj-panel-header)] text-[var(--vj-fg)]'
                        : 'hover:bg-[var(--vj-panel-header)]'
                    } ${f.virtual ? 'mt-1' : ''}`}
                    onClick={() => openFolder(f.path)}
                  >
                    <AssetIcon type={f.virtual ? 'recording' : 'folder'} size={14} />
                    <span className="min-w-0 flex-1 truncate">{f.name}</span>
                  </button>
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
        >
          {listing === null && folder !== RECORDINGS_FOLDER ? null : items.length === 0 ? (
            <p className={`px-2 py-0.5 ${MUTED}`} data-slot="project-empty">
              {emptyText}
            </p>
          ) : (
            <>
              {view === 'list' && !narrow && (
                <div aria-hidden="true" className={`flex gap-1.5 pr-2 pl-1 text-[11px] ${MUTED}`}>
                  <span className="w-[3px]" />
                  <span className="w-4" />
                  <span className="flex-1">Name</span>
                  <span className="w-24">Type</span>
                  <span className="w-28">Modified</span>
                </div>
              )}
              <div
                role="listbox"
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
              </div>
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
        className="flex flex-none items-center gap-2 border-t border-[var(--vj-panel-border)] px-2 py-1"
      >
        <h3 className={`text-[11px] font-semibold uppercase ${MUTED}`}>Set list</h3>
        <button
          type="button"
          disabled
          className={`rounded border border-[var(--vj-control-border)] px-2 py-0.5 ${MUTED}`}
        >
          Set list — later
        </button>
      </section>
    </div>
  );
}
