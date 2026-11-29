// The first-start project picker (PJ02, decision 0016): a small overlay in the editor, a minimal
// Unity Hub / UE Project Browser. Recent list (a missing folder is greyed and removable), New
// Project, Open Project and "Open the sample project". Choosing one runs the same flow as the File
// menu (stop Play, flush the scene, create / open, relaunch).
import type { RecentProject } from '../../../shared/project-switch';
import type { ProjectFlow } from './switch-flow';

const BTN =
  'rounded border border-[var(--vj-control-border)] bg-neutral-800 px-3 py-1 text-neutral-100 hover:bg-neutral-700';

export function ProjectPicker({
  recent,
  onRun,
  onRemove,
}: {
  recent: readonly RecentProject[];
  onRun: (flow: ProjectFlow) => void;
  onRemove: (path: string) => void;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70"
      data-testid="project-picker"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="project-picker-title"
        className="bg-vj-panel text-vj-panel-fg border-vj-panel-border w-[28rem] max-w-[92vw] rounded border p-4 text-sm shadow-xl"
      >
        <h2 id="project-picker-title" className="mb-1 text-base font-semibold text-neutral-100">
          Open a project
        </h2>
        <p className="mb-3 text-xs text-neutral-300">
          A project is a folder with your shaders and scenes. Switching projects restarts the app.
        </p>
        <div className="mb-3 flex flex-wrap gap-2">
          <button
            type="button"
            className={BTN}
            data-testid="picker-new"
            onClick={() => onRun({ command: 'project.new' })}
          >
            New Project...
          </button>
          <button
            type="button"
            className={BTN}
            data-testid="picker-open"
            onClick={() => onRun({ command: 'project.open' })}
          >
            Open Project...
          </button>
          <button
            type="button"
            className={BTN}
            data-testid="picker-sample"
            onClick={() => onRun({ command: 'project.sample' })}
          >
            Open the sample project
          </button>
        </div>
        <h3 className="mb-1 text-xs font-semibold text-neutral-300">Recent</h3>
        {recent.length === 0 ? (
          <p className="text-xs text-neutral-400" data-testid="picker-recent-empty">
            No recent projects yet.
          </p>
        ) : (
          <ul className="max-h-56 overflow-auto" data-testid="picker-recent">
            {recent.map((r, i) => (
              <li key={r.path} className="flex items-center gap-2 py-0.5">
                <button
                  type="button"
                  disabled={!r.exists}
                  className={`min-w-0 flex-1 truncate rounded px-2 py-1 text-left ${
                    r.exists
                      ? 'hover:bg-neutral-700'
                      : 'cursor-not-allowed text-neutral-400 line-through'
                  }`}
                  data-testid={`picker-recent-${i}`}
                  title={r.exists ? r.path : `${r.path} (missing)`}
                  onClick={() => onRun({ command: 'project.openRecent', path: r.path })}
                >
                  <span className="font-semibold">{r.name}</span>{' '}
                  <span className="text-xs text-neutral-400">
                    {r.path}
                    {r.exists ? '' : ' - missing'}
                  </span>
                </button>
                {!r.exists && (
                  <button
                    type="button"
                    className={`${BTN} px-2 py-0 text-xs`}
                    data-testid={`picker-remove-${i}`}
                    onClick={() => onRemove(r.path)}
                  >
                    Remove
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
