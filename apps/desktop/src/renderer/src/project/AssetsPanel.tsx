/**
 * Assets panel (U05, Production layout's bottom dock): read-only lists of the LUT files the grade
 * LUT field can load (`<sketch>/<name>.cube` under the sketches root, listed by main: editor role
 * only) and the recordings the Source panel plays (U08: the same shared list). Choosing a LUT loads it through the existing
 * `grade.lut` command (the same as typing its path into the grade LUT field). A list whose source
 * has nothing says "none yet".
 */
import { useCallback, useEffect, useState } from 'react';
import type { LutFileInfo } from '../../../shared/preload-api';
import { getSourceStore, refreshRecordingsSourceStore, useSource } from '../capture/source-store';
import { getEngineClient, useEngineEvent } from '../host/engine-client';
import { assetRows, type AssetRow } from './project-model';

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
                  title={`Load ${r.value} as the grade LUT (grade.lut)`}
                  className={`${ROW} focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-[-1px] focus-visible:outline-[var(--vj-control-border)] ${
                    r.value === lutPath
                      ? 'bg-[var(--vj-panel-header)] text-[var(--vj-fg)]'
                      : 'hover:bg-[var(--vj-panel-header)]'
                  }`}
                  onClick={() => getEngineClient().send({ type: 'grade.lut', path: r.value })}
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
