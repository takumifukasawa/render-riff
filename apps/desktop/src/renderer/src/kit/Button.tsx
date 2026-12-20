/** Button / IconButton (UI01, decision 0017). No `title` prop: a tooltip is `tip` (the Tooltip part). */
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Tooltip } from './Tooltip';

export type ButtonVariant =
  'default' | 'primary' | 'danger' | 'ok' | 'warn' | 'ghost' | 'link' | 'caption' | 'card';

export type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'title'> & {
  variant?: ButtonVariant;
  /** `sm` / `md` / `lg` = --vj-size-control-*; `lg` is the Show / touch target. */
  size?: 'sm' | 'md' | 'lg';
  /** Tooltip text (replaces `title=`). */
  tip?: string;
  /**
   * The label is data (a name, a path): the button shrinks to the room it has, the label ends in
   * an ellipsis and the full text is the tooltip. Put it LAST in its row (siblings stay put).
   */
  truncate?: boolean;
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'default',
    size = 'md',
    tip,
    truncate,
    className,
    type = 'button',
    children,
    ...rest
  },
  ref,
) {
  const btn = (
    <button
      ref={ref}
      type={type}
      data-variant={variant}
      data-size={size}
      data-tip={tip}
      data-truncate={truncate || undefined}
      className={`rr-btn${className ? ` ${className}` : ''}`}
      {...rest}
    >
      {truncate ? <span className="rr-truncate">{children}</span> : children}
    </button>
  );
  const auto = truncate && !tip && typeof children === 'string' ? children : undefined;
  if (auto && !rest.disabled)
    return (
      <Tooltip text={auto} ifTruncated>
        {btn}
      </Tooltip>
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
