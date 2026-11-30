// The first-start project picker (PJ02, decision 0016): a small overlay in the editor, a minimal
// Unity Hub / UE Project Browser. Recent list (a missing folder is greyed and removable), New
// Project, Open Project and "Open the sample project". Choosing one runs the same flow as the File
// menu (stop Play, flush the scene, create / open, relaunch).
// RV01 (review try-out F2): a failed choice shows its reason inline (the Console panel is under
// the overlay), and "Continue without a project" (or Escape) closes the picker: the app keeps
// today's fallback folder (packaged: <userData>/sketches) until File > New / Open Project.
import { useState } from 'react';
import type { RecentProject } from '../../../shared/project-switch';
import { Button, Dialog } from '../kit';
import { useFlowError } from './flow-error';
import type { ProjectFlow } from './switch-flow';

export function ProjectPicker({
  recent,
  onRun,
  onRemove,
}: {
  recent: readonly RecentProject[];
  onRun: (flow: ProjectFlow) => void;
  onRemove: (path: string) => void;
}) {
  const error = useFlowError();
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  return (
    <Dialog
      title="Open a project"
      testId="project-picker"
      onClose={() => setDismissed(true)}
      footer={
        <Button
          variant="ghost"
          data-testid="picker-continue"
          tip="Close the picker and keep working in the app's own folder; File > New Project / Open Project later"
          onClick={() => setDismissed(true)}
        >
          Continue without a project
        </Button>
      }
    >
      <p className="text-vj-panel-fg-muted mb-3 text-xs">
        A project is a folder with your shaders and scenes. Switching projects restarts the app.
      </p>
      <div className="mb-3 flex flex-wrap gap-2">
        <Button data-testid="picker-new" onClick={() => onRun({ command: 'project.new' })}>
          New Project...
        </Button>
        <Button data-testid="picker-open" onClick={() => onRun({ command: 'project.open' })}>
          Open Project...
        </Button>
        <Button data-testid="picker-sample" onClick={() => onRun({ command: 'project.sample' })}>
          Open the sample project
        </Button>
      </div>
      {error !== null && (
        <p
          role="alert"
          className="border-vj-state-danger-border bg-vj-state-danger-bg text-vj-state-danger-fg mb-3 rounded border px-2 py-1 text-xs break-words"
          data-testid="picker-error"
        >
          Could not open the project: {error}
        </p>
      )}
      <h3 className="text-vj-panel-fg-muted mb-1 text-xs font-semibold">Recent</h3>
      {recent.length === 0 ? (
        <p className="text-vj-panel-fg-muted text-xs" data-testid="picker-recent-empty">
          No recent projects yet.
        </p>
      ) : (
        <ul className="rr-picker-recent" data-testid="picker-recent">
          {recent.map((r, i) => (
            <li key={r.path} className="flex items-center gap-2 py-0.5">
              <Button
                variant="ghost"
                disabled={!r.exists}
                className="rr-list-row"
                tip={r.exists ? r.path : `${r.path} (missing)`}
                data-testid={`picker-recent-${i}`}
                onClick={() => onRun({ command: 'project.openRecent', path: r.path })}
              >
                <span className="min-w-0 truncate">
                  <span className="font-semibold">{r.name}</span>{' '}
                  <span className="text-vj-panel-fg-muted text-xs">
                    {r.path}
                    {r.exists ? '' : ' - missing'}
                  </span>
                </span>
              </Button>
              {!r.exists && (
                <Button data-testid={`picker-remove-${i}`} onClick={() => onRemove(r.path)}>
                  Remove
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
