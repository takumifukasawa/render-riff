/** Checkbox / Toggle (UI01): buttons with role checkbox / switch (aria-checked); Space / Enter toggle. */
import { forwardRef, type ButtonHTMLAttributes, type ReactElement, type ReactNode } from 'react';
import { Tooltip } from './Tooltip';

type CheckBase = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'title' | 'onChange' | 'role' | 'aria-checked' | 'children'
> & {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** The visible label (also its accessible name); without it pass `aria-label`. */
  children?: ReactNode;
};

export type CheckboxProps = CheckBase & {
  /** Neither on nor off (aria-checked="mixed"); a click turns it on. */
  mixed?: boolean;
};

/** A label that is cut off by an ellipsis shows its full text as the tooltip. */
function labelTip(label: ReactNode, el: ReactElement<{ 'data-tip'?: string }>) {
  return typeof label === 'string' && label ? (
    <Tooltip text={label} ifTruncated>
      {el}
    </Tooltip>
  ) : (
    el
  );
}

export const Checkbox = forwardRef<HTMLButtonElement, CheckboxProps>(function Checkbox(
  { checked, mixed, onChange, children, className, ...rest },
  ref,
) {
  return labelTip(
    children,
    <button
      ref={ref}
      type="button"
      role="checkbox"
      aria-checked={mixed ? 'mixed' : checked}
      className={`rr-check${className ? ` ${className}` : ''}`}
      onClick={() => onChange(mixed ? true : !checked)}
      {...rest}
    >
      <span className="rr-check-box" aria-hidden="true">
        {mixed ? '−' : checked ? '✓' : ''}
      </span>
      <span className="rr-check-label rr-truncate">{children}</span>
    </button>,
  );
});

export const Toggle = forwardRef<HTMLButtonElement, CheckBase>(function Toggle(
  { checked, onChange, children, className, ...rest },
  ref,
) {
  return labelTip(
    children,
    <button
      ref={ref}
      type="button"
      role="switch"
      aria-checked={checked}
      className={`rr-check${className ? ` ${className}` : ''}`}
      onClick={() => onChange(!checked)}
      {...rest}
    >
      <span className="rr-switch-track" aria-hidden="true">
        <span className="rr-switch-thumb" />
      </span>
      <span className="rr-check-label rr-truncate">{children}</span>
    </button>,
  );
});
