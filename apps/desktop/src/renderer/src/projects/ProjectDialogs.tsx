/**
 * Draws the project flow's in-app dialogs (UI04, decision 0017): the folder browser for Open / New
 * Project and the "import the current work?" question. Mounted once in the editor (App.tsx).
 */
import { useState } from 'react';
import { formatImportSummary, type ImportSummary } from '../../../shared/project-switch';
import { Button, Checkbox, Dialog } from '../kit';
import { FolderPicker } from './FolderPicker';
import { useProjectDialogs } from './project-dialogs';

function ImportQuestion({
  summary,
  onAnswer,
}: {
  summary: ImportSummary;
  onAnswer: (a: 'cancel' | { import: boolean }) => void;
}) {
  const [on, setOn] = useState(true);
  return (
    <Dialog
      title="Import the current work into the new project?"
      testId="import-dialog"
      onClose={() => onAnswer('cancel')}
      footer={
        <>
          <Button data-testid="import-cancel" onClick={() => onAnswer('cancel')}>
            Cancel
          </Button>
          <Button
            variant="primary"
            data-autofocus
            data-testid="import-create"
            onClick={() => onAnswer({ import: on })}
          >
            Create Project
          </Button>
        </>
      }
    >
      <p className="rr-fp-hint">
        The new project starts from the sample. Files found in the current folder:
      </p>
      <pre className="rr-fp-pre" data-testid="import-summary">
        {formatImportSummary(summary)}
      </pre>
      <Checkbox checked={on} data-testid="import-checkbox" onChange={setOn}>
        Import the current work into the new project
      </Checkbox>
      <p className="rr-fp-hint">Nothing is moved or deleted from the current folder.</p>
    </Dialog>
  );
}

export function ProjectDialogs() {
  const { folder, importAsk } = useProjectDialogs();
  return (
    <>
      {folder && (
        <FolderPicker
          kind={folder.kind}
          start={folder.start}
          places={folder.places}
          confirm={folder.confirm}
          onDone={folder.resolve}
        />
      )}
      {importAsk && <ImportQuestion summary={importAsk.summary} onAnswer={importAsk.resolve} />}
    </>
  );
}
