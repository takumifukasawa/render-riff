/**
 * SB05 (decision 0022 E): "Run this project's scripts?" A kit Dialog in the editor (no OS dialog:
 * it never takes focus from another app). What a script can do is the output window's preload API
 * and page (shared/script-safety.ts). Mounted once in the editor (App.tsx).
 */
import { useEffect, useState } from 'react';
import { SCRIPT_TRUST_SAME_RIGHTS, SCRIPT_TRUST_TITLE } from '../../../shared/script-safety';
import { Button, Dialog } from '../kit';
import {
  answerScriptTrust,
  connectScriptTrustPrompt,
  createScriptTrustPrompt,
  useScriptTrustAsk,
} from './script-trust-prompt';
import './script-trust.css';

export function ScriptTrustPrompt() {
  const [store] = useState(() => {
    const api = window.api?.scriptTrust;
    return api ? createScriptTrustPrompt(api) : null;
  });
  useEffect(() => (store ? connectScriptTrustPrompt(store) : undefined), [store]);
  const ask = useScriptTrustAsk(store);
  if (!store || !ask) return null;
  return (
    <Dialog
      title={SCRIPT_TRUST_TITLE}
      testId="script-trust-dialog"
      size="lg"
      onClose={() => void answerScriptTrust(store, 'dismiss')}
      footer={
        <>
          <Button
            data-testid="script-trust-deny"
            onClick={() => void answerScriptTrust(store, 'deny')}
          >
            Don’t Run Scripts
          </Button>
          <Button
            variant="primary"
            data-autofocus
            data-testid="script-trust-allow"
            onClick={() => void answerScriptTrust(store, 'allow')}
          >
            Trust and Run
          </Button>
        </>
      }
    >
      <p className="rr-trust-text">
        The project <strong>{ask.project}</strong> has {ask.files} script file
        {ask.files === 1 ? '' : 's'} in its scripts/ folder.
      </p>
      <p className="rr-trust-muted" data-testid="script-trust-root">
        {ask.root}
      </p>
      <p className="rr-trust-text">{SCRIPT_TRUST_SAME_RIGHTS}</p>
      <ul className="rr-trust-list" data-testid="script-trust-powers">
        {ask.powers.map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ul>
      <p className="rr-trust-muted">
        Your answer is kept for this project on this computer. File › Run Project Scripts… asks
        again. Escape: not now (asked again next time).
      </p>
    </Dialog>
  );
}
