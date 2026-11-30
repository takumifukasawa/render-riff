/** Button / IconButton (UI01, decision 0017). No `title` prop: a tooltip is `tip` (the Tooltip part). */
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Tooltip } from './Tooltip';

export type ButtonVariant = 'default' | 'primary' | 'danger' | 'ok' | 'warn' | 'ghost';

export type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'title'> & {
  variant?: ButtonVariant;
  /** `sm` / `md` / `lg` = --vj-size-control-*; `lg` is the Show / touch target. */
  size?: 'sm' | 'md' | 'lg';
  /** Tooltip text (replaces `title=`). */
  tip?: string;
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'default', size = 'md', tip, className, type = 'button', ...rest },
  ref,
) {
  const btn = (
    <button
      ref={ref}
      type={type}
      data-variant={variant}
      data-size={size}
      data-tip={tip}
      className={`rr-btn${className ? ` ${className}` : ''}`}
      {...rest}
    />
  );
  if (!tip) return btn;
  // a disabled button gets no mouse events: its tip hangs on a wrapper (the reason it is disabled)
  return rest.disabled ? (
    <Tooltip text={tip}>
      <span className="rr-tip-anchor">{btn}</span>
    </Tooltip>
  ) : (
    <Tooltip text={tip}>{btn}</Tooltip>
  );
});

export type IconButtonProps = Omit<ButtonProps, 'children' | 'tip' | 'aria-label'> & {
  /** The accessible name AND the tooltip. */
  label: string;
  /** The icon (an inline SVG or a glyph). */
  children: ReactNode;
};

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, className, children, ...rest },
  ref,
) {
  return (
    <Button
      ref={ref}
      aria-label={label}
      tip={label}
      className={`rr-icon-btn${className ? ` ${className}` : ''}`}
      {...rest}
    >
      {children}
    </Button>
  );
});
