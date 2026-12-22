/**
 * G3-6: the VFX panel's "name a new file" dialog (kit Dialog; "New custom module…" and "Duplicate
 * as…"). The field checks the name as it is typed (`problem`); Enter or the primary button runs
 * `submit`, which keeps the dialog open with its reason when it fails.
 */
import { useId, useState } from 'react';
import { Button, Dialog, TextField } from '../kit';
import type { Done } from './effect-actions';

export type NameDialogProps = {
  title: string;
  /** The field's label (e.g. "Module name"). */
  label: string;
  /** Shown after the field (e.g. ".glsl"). */
  suffix?: string;
  initial: string;
  action: string;
  problem: (name: string) => string | null;
  submit: (name: string) => Promise<Done>;
  onClose: () => void;
  testId: string;
};

export function NameDialog(p: NameDialogProps) {
  const [name, setName] = useState(p.initial);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const msgId = useId();
  const problem = p.problem(name.trim());
  const shown = failed ?? (name.trim() === '' ? null : problem);
  const run = async () => {
    if (problem !== null || busy) return;
    setBusy(true);
    const r = await p.submit(name.trim());
    setBusy(false);
    if (r.ok) p.onClose();
    else setFailed(r.reason);
  };
  return (
    <Dialog
      title={p.title}
      testId={p.testId}
      onClose={p.onClose}
      footer={
        <>
          <Button data-testid={`${p.testId}-cancel`} onClick={p.onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            data-testid={`${p.testId}-ok`}
            disabled={problem !== null || busy}
            onClick={() => void run()}
          >
            {p.action}
          </Button>
        </>
      }
    >
      <form
        className="rr-vfx-name"
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        <TextField
          data-autofocus
          aria-label={p.label}
          data-testid={`${p.testId}-name`}
          value={name}
          invalid={shown !== null}
          aria-describedby={msgId}
          onChange={(e) => {
            setName(e.target.value);
            setFailed(null);
          }}
        />
        {p.suffix && <span className="rr-readout rr-readout-muted">{p.suffix}</span>}
      </form>
      <div id={msgId} className="rr-vfx-name-msg" role="status" data-testid={`${p.testId}-msg`}>
        {shown ?? ''}
      </div>
    </Dialog>
  );
}
