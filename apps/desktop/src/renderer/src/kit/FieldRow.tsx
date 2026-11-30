/** FieldRow (UI01): label + control, the Details layout (label column, control fills the rest). */
import { useId, type ReactNode } from 'react';

export type FieldIds = { labelId: string; controlId: string };

export type FieldRowProps = {
  label: string;
  /** The control, or a function that gets the ids to wire it (`id` / `aria-labelledby`). */
  children: ReactNode | ((ids: FieldIds) => ReactNode);
  hint?: string;
  testId?: string;
};

export function FieldRow({ label, children, hint, testId }: FieldRowProps) {
  const uid = useId();
  const ids: FieldIds = { labelId: `${uid}-label`, controlId: `${uid}-control` };
  return (
    <div className="rr-field" data-testid={testId}>
      <label id={ids.labelId} htmlFor={ids.controlId} className="rr-field-label">
        {label}
      </label>
      <div className="rr-field-control" role="group" aria-labelledby={ids.labelId}>
        {typeof children === 'function' ? children(ids) : children}
      </div>
      {hint && <div className="rr-field-hint">{hint}</div>}
    </div>
  );
}
