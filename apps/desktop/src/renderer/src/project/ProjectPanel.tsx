/**
 * Project panel (U05, Production layout's left dock): the sketch folder's shader files, i.e. the
 * editable functions the app knows (editor/functions/registry.ts), grouped. Choosing one shows it
 * in the code editor; a file whose last apply left diagnostics carries an error mark (read from
 * the function sessions; the Console panel is U04's). The set list has a disabled placeholder.
 */
import type { ProjectGroup } from './project-model';

export type ProjectPanelProps = {
  groups: readonly ProjectGroup[];
  onSelect: (id: string) => void;
};

const HEADING =
  'px-2 pt-2 pb-1 text-[11px] font-semibold uppercase text-[var(--vj-panel-fg-muted)]';

export function ProjectPanel({ groups, onSelect }: ProjectPanelProps) {
  return (
    <div
      className="bg-vj-panel text-vj-panel-fg h-full overflow-auto pb-2 text-xs"
      data-slot="project-panel"
    >
      <section aria-label="Shaders">
        <h3 className={HEADING}>Shaders</h3>
        {groups.map((g) => (
          <div key={g.group} role="group" aria-label={g.group}>
            <div className="px-2 pt-1 text-[11px] text-[var(--vj-panel-fg-muted)]">{g.group}</div>
            <ul>
              {g.items.map((it) => (
                <li key={it.id}>
                  <button
                    type="button"
                    data-function-id={it.id}
                    data-error={it.error || undefined}
                    aria-current={it.active ? 'true' : undefined}
                    aria-label={`${it.path}${it.dirty ? ', unsaved' : ''}${it.error ? ', compile error' : ''}`}
                    title={`${it.label}: ${it.path}`}
                    className={`flex w-full items-center gap-1 px-3 py-0.5 text-left focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-[-1px] focus-visible:outline-[var(--vj-control-border)] ${
                      it.active
                        ? 'bg-[var(--vj-panel-header)] text-[var(--vj-fg)]'
                        : 'hover:bg-[var(--vj-panel-header)]'
                    }`}
                    onClick={() => onSelect(it.id)}
                  >
                    <span className="min-w-0 flex-1 truncate">
                      {it.path.replace(/^sketches\//, '')}
                    </span>
                    {it.dirty && (
                      <span aria-hidden="true" title="Unsaved edits">
                        ●
                      </span>
                    )}
                    {it.error && (
                      <span
                        aria-hidden="true"
                        title="Compile error"
                        data-mark="error"
                        className="font-bold text-[color:var(--vj-error-underline)]"
                      >
                        !
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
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
