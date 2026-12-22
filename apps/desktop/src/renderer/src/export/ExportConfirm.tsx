/**
 * Draws the export's confirm step (export-confirm.ts): the check report before anything is
 * written. Mounted once in the editor (App.tsx).
 */
import { exportReportLines } from '../../../shared/export/report';
import { Button, Dialog } from '../kit';
import '../projects/folder-picker.css';
import { useExportConfirm } from './export-confirm';

export function ExportConfirm() {
  const req = useExportConfirm();
  if (!req) return null;
  const { report, resolve } = req;
  const lines = exportReportLines(report);
  return (
    <Dialog
      title={
        report.ok ? `Export scene "${report.scene}"?` : `Export of scene "${report.scene}" stopped`
      }
      testId="export-confirm"
      size="lg"
      onClose={() => resolve(false)}
      footer={
        report.ok ? (
          <>
            <Button data-testid="export-confirm-cancel" onClick={() => resolve(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              data-autofocus
              data-testid="export-confirm-go"
              onClick={() => resolve(true)}
            >
              Export
            </Button>
          </>
        ) : (
          <Button data-autofocus data-testid="export-confirm-close" onClick={() => resolve(false)}>
            Close
          </Button>
        )
      }
    >
      <pre className="rr-fp-pre" data-testid="export-confirm-report">
        {lines.map((l) => `${l.level === 'info' ? '' : `${l.level}: `}${l.message}`).join('\n')}
      </pre>
    </Dialog>
  );
}
