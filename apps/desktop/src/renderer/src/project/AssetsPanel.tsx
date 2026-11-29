/**
 * Assets panel (U05, Production layout's bottom dock): read-only lists of the LUT files the grade
 * LUT field can load (`<sketch>/<name>.cube` under the sketches root, listed by main: editor role
 * only) and the recordings the Source panel plays (U08: the same shared list). P401: choosing a
 * LUT sets the winning Post Process Volume's LUT file (a scene edit, one undo step: the same as
 * typing its path into the volume's LUT field); with no volume it loads it live through the
 * `grade.lut` command. A list whose source has nothing says "none yet".
 */
import { useCallback, useEffect, useState } from 'react';
import type { LutFileInfo } from '../../../shared/preload-api';
import { getSourceStore, refreshRecordingsSourceStore, useSource } from '../capture/source-store';
import { getEngineClient, useEngineEvent } from '../host/engine-client';
import { assetRows, type AssetRow } from './project-model';
import { POST_LUT_PATH_ID, postFieldPath, winningPostVolume } from '@render-riff/scene';
import { appSceneRegistry } from '../scene/app-registry';
import { setEntityValue } from '../scene/scene-edits';
import { useEditorScene, type EditorSceneView } from '../scene/use-editor-scene';

/** P401: the winning volume's LUT file (scene edit), else the live `grade.lut` command. */
function chooseLut(view: EditorSceneView | null, path: string): void {
  const vol = view ? winningPostVolume(view.scene, appSceneRegistry) : null;
  if (view && vol) {
    const at = ['actor', 'data', ...postFieldPath(POST_LUT_PATH_ID)];
    if (setEntityValue(view.store, vol.id, at, path, 'Set LUT file')) return;
  }
  getEngineClient().send({ type: 'grade.lut', path });
}

const HEADING =
  'px-2 pt-2 pb-1 text-[11px] font-semibold uppercase text-[var(--vj-panel-fg-muted)]';
const ROW = 'grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-3 py-0.5 text-left';

function None() {
  return <p className="px-3 py-0.5 text-[var(--vj-panel-fg-muted)]">none yet</p>;
}

function RowText({ row }: { row: AssetRow }) {
  return (
    <>
      <span className="truncate">{row.name}</span>
      <span className="text-[var(--vj-panel-fg-muted)]">{row.kind}</span>
    </>
  );
}

export function AssetsPanel() {
  const [luts, setLuts] = useState<LutFileInfo[]>([]);
  // U08: the recordings are the window's shared list (capture/source-store.ts, also the Source
  // panel's), not a second listing
  const { recordings, listError } = useSource();
  const [lutError, setError] = useState<string | null>(null);
  const error = lutError ?? listError;
  const post = useEngineEvent('hud.tick')?.engine.post;
  const lutPath = typeof post?.['grade.lut.path'] === 'string' ? post['grade.lut.path'] : '';
  const view = useEditorScene();

  const refresh = useCallback(() => {
    const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));
    void window.api?.assets?.listLuts().then(setLuts, fail);
    void refreshRecordingsSourceStore(getSourceStore());
  }, []);
  useEffect(refresh, [refresh]);

  const rows = assetRows({ luts, recordings });
  return (
    <div
      className="bg-vj-panel text-vj-panel-fg h-full overflow-auto pb-2 text-xs"
      data-slot="assets-panel"
    >
      <div className="flex items-center gap-2 px-2 pt-1">
        <button
          type="button"
          className="rounded border border-[var(--vj-control-border)] px-2 py-0.5 hover:text-[var(--vj-fg)]"
          title="List the LUT files and recordings again"
          onClick={() => {
            setError(null);
            refresh();
          }}
        >
          Refresh
        </button>
        {error && (
          <span className="text-[color:var(--vj-error-underline)]" data-slot="assets-error">
            {error}
          </span>
        )}
      </div>
      <section aria-label="LUTs" data-slot="assets-luts">
        <h3 className={HEADING}>LUTs</h3>
        {rows.luts.length === 0 ? (
          <None />
        ) : (
          <ul>
            {rows.luts.map((r) => (
              <li key={r.value}>
                <button
                  type="button"
                  data-lut-path={r.value}
                  aria-pressed={r.value === lutPath}
                  title={`Use ${r.value} as the Post Process Volume's LUT`}
                  className={`${ROW} focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-[-1px] focus-visible:outline-[var(--vj-control-border)] ${
                    r.value === lutPath
                      ? 'bg-[var(--vj-panel-header)] text-[var(--vj-fg)]'
                      : 'hover:bg-[var(--vj-panel-header)]'
                  }`}
                  onClick={() => chooseLut(view, r.value)}
                >
                  <RowText row={r} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-label="Recordings" data-slot="assets-recordings">
        <h3 className={HEADING}>Recordings</h3>
        {rows.recordings.length === 0 ? (
          <None />
        ) : (
          <ul>
            {rows.recordings.map((r) => (
              <li key={r.value} className={ROW}>
                <RowText row={r} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
