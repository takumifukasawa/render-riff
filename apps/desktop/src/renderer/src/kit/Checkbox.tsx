/** Checkbox / Toggle (UI01): buttons with role checkbox / switch (aria-checked); Space / Enter toggle. */
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';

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

export const Checkbox = forwardRef<HTMLButtonElement, CheckboxProps>(function Checkbox(
  { checked, mixed, onChange, children, className, ...rest },
  ref,
) {
  return (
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
      {children}
    </button>
  );
});

export const Toggle = forwardRef<HTMLButtonElement, CheckBase>(function Toggle(
  { checked, onChange, children, className, ...rest },
  ref,
) {
  return (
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
      {children}
    </button>
  );
});
