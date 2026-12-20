/**
 * Spinbutton (UI10): the shell of a scrub number (Inspector NumberField): a focusable box with
 * role spinbutton that shows a value and is dragged / clicked by its owner (pointer handlers are
 * passed through; the gesture model stays in `inspector/scrub.ts`). Looks like a TextField and
 * clips its text with an ellipsis (a fixed slot, the layout stability rule). `tip` is the tooltip.
 */
import { forwardRef, type HTMLAttributes, type ReactNode } from 'react';
import { Tooltip } from './Tooltip';

export type SpinbuttonProps = Omit<HTMLAttributes<HTMLElement>, 'role' | 'title'> & {
  'aria-label': string;
  value: number;
  disabled?: boolean;
  tip?: string;
  testId?: string;
  children: ReactNode;
};

export const Spinbutton = forwardRef<HTMLDivElement, SpinbuttonProps>(function Spinbutton(
  { value, disabled, tip, testId, className, children, ...rest },
  ref,
) {
  const box = (
    <div
      ref={ref}
      role="spinbutton"
      tabIndex={disabled ? -1 : 0}
      aria-valuenow={value}
      aria-disabled={disabled || undefined}
      data-testid={testId}
      className={`rr-text rr-number${className ? ` ${className}` : ''}`}
      {...rest}
    >
      <span className="rr-number-text">{children}</span>
    </div>
  );
  return tip ? <Tooltip text={tip}>{box}</Tooltip> : box;
});
