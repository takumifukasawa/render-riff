/** UL1: one labelled state row of a compare cell. */
import type { ReactNode } from 'react';

/** One labelled state of a part (the label is lab text, not a product hint). */
export function St({ s, children }: { s: string; children: ReactNode }) {
  return (
    <div className="lab-state">
      <span className="lab-state-name">{s}</span>
      <div className="lab-state-body">{children}</div>
    </div>
  );
}
