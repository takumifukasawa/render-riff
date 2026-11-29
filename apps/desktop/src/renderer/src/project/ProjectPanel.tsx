/**
 * Project panel (U05, PJ03; Production layout's left dock): the project folder as a tree (Unity
 * Project window / UE Content Browser, compact; decision 0016 Q104). Folders collapse (kept in
 * this browser's storage). Files carry a type label: shader / SDF map rows show their editable
 * function in the code editor (unsaved and compile-error marks, read from the function sessions;
 * the Console panel is U04's); a `.cube` LUT one level under the root loads as the grade LUT
 * (P401: sets the winning Post Process Volume's LUT file, one undo step; with no volume it loads
 * it live through `grade.lut`); the open scene is marked (opening another is not offered);
 * `project.json` shows the project's name; anything else is listed greyed. A "Recordings"
 * section lists the recordings the Source panel plays (U08's shared list; they still live in the
 * app's user data, not the project). The tree comes from main's read-only listing (bounded);
 * it is read again on demand, when a sketch file changes on disk, or the function / scene set
 * changes: no polling. The set list has a disabled placeholder.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ProjectTreeListing } from '../../../shared/project-tree';
import { getSourceStore, refreshRecordingsSourceStore, useSource } from '../capture/source-store';
import type { EditableFunction } from '../editor/functions/registry';
import { getEngineClient, useEngineEvent } from '../host/engine-client';
import { POST_LUT_PATH_ID, postFieldPath, winningPostVolume } from '@render-riff/scene';
import { appSceneRegistry } from '../scene/app-registry';
import { setEntityValue } from '../scene/scene-edits';
import { useEditorScene, type EditorSceneView } from '../scene/use-editor-scene';
import { projectTreeRows, recordingRows, type TreeRow } from './project-model';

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

function loadCollapsed(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]') as unknown;
    return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

function saveCollapsed(s: ReadonlySet<string>): void {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...s]));
  } catch {
    // storage blocked: the folders just open again next time
  }
}

const HEADING =
  'px-2 pt-2 pb-1 text-[11px] font-semibold uppercase text-[var(--vj-panel-fg-muted)]';
const FOCUS =
  'focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-[-1px] focus-visible:outline-[var(--vj-control-border)]';
const ROW = `flex w-full items-center gap-1 py-0.5 pr-3 text-left ${FOCUS}`;

function RowBody({ row }: { row: TreeRow }) {
  return (
    <>
      <span className="min-w-0 flex-1 truncate">{row.name}</span>
      {row.projectName !== undefined && (
        <span className="text-[var(--vj-panel-fg-muted)]" data-mark="project-name">
          {row.projectName}
        </span>
      )}
      {row.open && (
        <span className="text-[var(--vj-panel-fg-muted)]" data-mark="open">
          open
        </span>
      )}
      {row.dirty && (
        <span aria-hidden="true" title="Unsaved edits">
          ●
        </span>
      )}
      {row.error && (
        <span
          aria-hidden="true"
          title="Compile error"
          data-mark="error"
          className="font-bold text-[color:var(--vj-error-underline)]"
        >
          !
        </span>
      )}
      {row.label !== '' && (
        <span className="text-[var(--vj-panel-fg-muted)]" aria-hidden="true">
          {row.label}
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
  const [error, setError] = useState<string | null>(null);
  // U08: the recordings are the window's shared list (capture/source-store.ts, also the Source
  // panel's), not a second listing
  const { recordings, listError } = useSource();
  const post = useEngineEvent('hud.tick')?.engine.post;
  const lutPath = typeof post?.['grade.lut.path'] === 'string' ? post['grade.lut.path'] : '';
  const view = useEditorScene();
  const sceneName = view?.store.name ?? null;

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

  const rows = useMemo(
    () =>
      projectTreeRows(listing?.entries ?? [], {
        functions,
        activeId,
        dirtyIds,
        errorIds,
        sceneName,
        projectName: listing?.projectName ?? null,
        collapsed,
      }),
    [listing, functions, activeId, dirtyIds, errorIds, sceneName, collapsed],
  );

  const toggle = (path: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(path)) next.add(path);
      saveCollapsed(next);
      return next;
    });

  const recs = recordingRows(recordings);
  const shownError = error ?? listError;
  return (
    <div
      className="bg-vj-panel text-vj-panel-fg h-full overflow-auto pb-2 text-xs"
      data-slot="project-panel"
    >
      <div className="flex items-center gap-2 px-2 pt-1">
        <button
          type="button"
          className="rounded border border-[var(--vj-control-border)] px-2 py-0.5 hover:text-[var(--vj-fg)]"
          title="List the project folder and the recordings again"
          onClick={refresh}
        >
          Refresh
        </button>
        {shownError && (
          <span className="text-[color:var(--vj-error-underline)]" data-slot="project-error">
            {shownError}
          </span>
        )}
      </div>
      <section aria-label="Project files" data-slot="project-tree">
        <h3 className={HEADING}>Project</h3>
        {listing === null ? null : rows.length === 0 ? (
          <p className="px-3 py-0.5 text-[var(--vj-panel-fg-muted)]">empty folder</p>
        ) : (
          <ul>
            {rows.map((row) => {
              const pad = { paddingLeft: `${8 + row.depth * 12}px` };
              return (
                <li key={row.path}>
                  {row.kind === 'dir' ? (
                    <button
                      type="button"
                      data-folder-path={row.path}
                      aria-expanded={row.expanded}
                      title={row.path}
                      style={pad}
                      className={`${ROW} hover:bg-[var(--vj-panel-header)]`}
                      onClick={() => toggle(row.path)}
                    >
                      <span aria-hidden="true">{row.expanded ? '▾' : '▸'}</span>
                      <span className="min-w-0 flex-1 truncate">{row.name}</span>
                    </button>
                  ) : row.lutPath !== undefined ? (
                    <button
                      type="button"
                      data-lut-path={row.lutPath}
                      aria-pressed={row.lutPath === lutPath}
                      title={`Use ${row.lutPath} as the Post Process Volume's LUT`}
                      style={pad}
                      className={`${ROW} ${
                        row.lutPath === lutPath
                          ? 'bg-[var(--vj-panel-header)] text-[var(--vj-fg)]'
                          : 'hover:bg-[var(--vj-panel-header)]'
                      }`}
                      onClick={() => chooseLut(view, row.lutPath!)}
                    >
                      <RowBody row={row} />
                    </button>
                  ) : row.functionId !== undefined ? (
                    <button
                      type="button"
                      data-function-id={row.functionId}
                      data-error={row.error || undefined}
                      aria-current={row.active ? 'true' : undefined}
                      aria-label={`${row.path}${row.dirty ? ', unsaved' : ''}${row.error ? ', compile error' : ''}`}
                      title={`${row.path}`}
                      style={pad}
                      className={`${ROW} ${
                        row.active
                          ? 'bg-[var(--vj-panel-header)] text-[var(--vj-fg)]'
                          : 'hover:bg-[var(--vj-panel-header)]'
                      }`}
                      onClick={() => onSelect(row.functionId!)}
                    >
                      <RowBody row={row} />
                    </button>
                  ) : (
                    <div
                      data-file-path={row.path}
                      data-kind={row.kind}
                      aria-current={row.open ? 'true' : undefined}
                      // RV01 (review try-out F6): a greyed row says why it does nothing
                      title={row.reason ? `${row.path}: ${row.reason}` : row.path}
                      data-reason={row.reason}
                      style={pad}
                      className={`${ROW} cursor-default ${
                        row.kind === 'scene' || row.kind === 'project'
                          ? 'text-[var(--vj-panel-fg)]'
                          : 'text-[var(--vj-panel-fg-muted)] opacity-60'
                      }`}
                    >
                      <RowBody row={row} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {listing?.truncated && (
          <p className="px-3 py-0.5 text-[var(--vj-panel-fg-muted)]" data-slot="project-truncated">
            the folder is large: the list is cut short
          </p>
        )}
      </section>
      <section aria-label="Recordings" data-slot="project-recordings">
        <h3 className={HEADING}>Recordings (app data)</h3>
        {recs.length === 0 ? (
          <p className="px-3 py-0.5 text-[var(--vj-panel-fg-muted)]">none yet</p>
        ) : (
          <ul>
            {recs.map((r) => (
              <li key={r.value} className={`${ROW} pl-3`}>
                <span className="min-w-0 flex-1 truncate">{r.name}</span>
                <span className="text-[var(--vj-panel-fg-muted)]">{r.kind}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-label="Set list" data-slot="project-set-list">
        <h3 className={HEADING}>Set list</h3>
        <button
          type="button"
          disabled
          className="mx-2 rounded border border-[var(--vj-control-border)] px-2 py-0.5 text-[var(--vj-panel-fg-muted)]"
        >
          Set list — later
        </button>
      </section>
    </div>
  );
}
