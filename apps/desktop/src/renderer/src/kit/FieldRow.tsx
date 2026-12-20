/** FieldRow (UI01): label + control, the Details layout (label column, control fills the rest). */
import { useId, type ReactNode } from 'react';
import { Tooltip } from './Tooltip';

export type FieldIds = { labelId: string; controlId: string };

export type FieldRowProps = {
  label: ReactNode;
  /** The control, or a function that gets the ids to wire it (`id` / `aria-labelledby`). */
  children: ReactNode | ((ids: FieldIds) => ReactNode);
  hint?: string;
  testId?: string;
  /** `data-row` (a row key for tests and search). */
  rowKey?: string;
  /** Tooltip over the whole row (replaces `title=`). */
  tip?: string;
};

export function FieldRow({ label, children, hint, testId, rowKey, tip }: FieldRowProps) {
  const uid = useId();
  const ids: FieldIds = { labelId: `${uid}-label`, controlId: `${uid}-control` };
  const row = (
    <div className="rr-field" data-testid={testId} data-row={rowKey}>
      {typeof label === 'string' && label ? (
        <Tooltip text={label} ifTruncated>
          <label id={ids.labelId} htmlFor={ids.controlId} className="rr-field-label rr-truncate">
            {label}
          </label>
        </Tooltip>
      ) : (
        <label id={ids.labelId} htmlFor={ids.controlId} className="rr-field-label rr-truncate">
          {label}
        </label>
      )}
      <div className="rr-field-control" role="group" aria-labelledby={ids.labelId}>
        {typeof children === 'function' ? children(ids) : children}
      </div>
      {hint && (
        <Tooltip text={hint} ifTruncated>
          <div className="rr-field-hint rr-truncate">{hint}</div>
        </Tooltip>
      )}
    </div>
  );
  return tip ? <Tooltip text={tip}>{row}</Tooltip> : row;
}
